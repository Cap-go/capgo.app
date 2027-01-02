import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendInternalLog, safeHeaders, startInternalLog } from '../src/support/internal-log.ts'
import { redactSecrets } from '../src/support/redact.ts'
import { test as t } from 'bun:test'

t('writes redacted lines to the log file', () => {
  const dir = join(tmpdir(), `capgo-ilog-${Date.now()}`)
  const path = startInternalLog('com.example.app', dir)
  assert.ok(path)
  appendInternalLog('normal line')
  appendInternalLog('Authorization: Bearer SECRETTOKEN123')
  const content = readFileSync(path, 'utf8')
  assert.ok(content.includes('normal line'))
  assert.ok(!content.includes('SECRETTOKEN123'))
  assert.ok(content.includes('[REDACTED]'))
  rmSync(dir, { recursive: true, force: true })
})

t('safeHeaders logs useful response headers but never sensitive ones', () => {
  const headers = new Headers({
    'date': 'Mon, 08 Jun 2026 10:37:08 GMT',
    'x-request-id': 'req-abc123',
    'x-ratelimit-remaining': '42',
    'content-type': 'application/json',
    // sensitive — must NOT appear:
    'set-cookie': 'session=topsecret',
    'authorization': 'Bearer SHOULD_NEVER_LOG',
    'www-authenticate': 'Bearer error="invalid_token"',
  })
  const out = safeHeaders(headers)
  assert.ok(out.includes('date=Mon, 08 Jun 2026 10:37:08 GMT')) // clock-skew signal
  assert.ok(out.includes('x-request-id=req-abc123')) // escalation handle
  assert.ok(out.includes('x-ratelimit-remaining=42'))
  assert.ok(out.includes('www-authenticate=Bearer error="invalid_token"')) // auth-failure detail (not a secret)
  assert.ok(!out.includes('topsecret')) // set-cookie excluded
  assert.ok(!out.includes('SHOULD_NEVER_LOG')) // request auth header never logged
})

// ── redact ──
t('redacts bearer tokens', () => {
  const out = redactSecrets('Authorization: Bearer abc123DEF456ghi789')
  assert.ok(!out.includes('abc123DEF456ghi789'))
  assert.ok(out.includes('[REDACTED]'))
})

t('redacts capgo api keys (capgkey/capg_ prefixes)', () => {
  const out = redactSecrets('using key capg_1234567890abcdef and capgkey=zzzzzzzzzzzz')
  assert.ok(!out.includes('capg_1234567890abcdef'))
  assert.ok(!out.includes('zzzzzzzzzzzz'))
})

t('redacts PEM private key blocks', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIabc\nDEF==\n-----END PRIVATE KEY-----'
  const out = redactSecrets(`key:\n${pem}\ndone`)
  assert.ok(out.includes('done'))
  assert.ok(!out.includes('MIIabc'))
  assert.ok(out.includes('[REDACTED PRIVATE KEY]'))
})

t('redacts JSON-style secrets from raw API error bodies', () => {
  const out = redactSecrets('{"error":"invalid","access_token":"ya29.SECRETVALUE123","detail":"x"}')
  assert.ok(!out.includes('ya29.SECRETVALUE123'))
  assert.ok(out.includes('[REDACTED]'))
  assert.ok(out.includes('"detail":"x"')) // non-secret fields preserved
})

t('redacts p8/pem-keyed values (ASC helper log props) but keeps p8Path', () => {
  const out = redactSecrets('asc-helper error: bad key {"p8":"PRIVKEYBASE64SECRET","pem":"PEMSECRET","p8Path":"/Users/x/AuthKey_ABC.p8","attempt":2}')
  assert.ok(!out.includes('PRIVKEYBASE64SECRET'))
  assert.ok(!out.includes('PEMSECRET'))
  assert.ok(out.includes('/Users/x/AuthKey_ABC.p8'), 'the .p8 file PATH is useful for support, not a secret — kept')
  assert.ok(out.includes('"attempt":2'), 'non-secret context preserved')
})
