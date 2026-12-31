// Support feature: internal log, secret redaction, mailto, help menu, bundle files,
// contact flow and the pre-AI upload gate. internal-log runs first so its
// null-before-start contract sees fresh module state.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync, inflateRawSync } from 'node:zlib'
import { renderBundleWithinGzCap, renderOnboardingSupportBundle, writeSupportBundleFiles } from '../src/onboarding-support.ts'
import { contactSupport, resetSupportUploadCacheForTests } from '../src/support/contact-support.ts'
import { buildHelpMenuOptions } from '../src/support/help-menu.ts'
import { appendInternalLog, getInternalLogPath, safeHeaders, startInternalLog } from '../src/support/internal-log.ts'
import { buildMailtoUrl, MAILTO_BODY_MAX } from '../src/support/mailto.ts'
import { redactSecrets } from '../src/support/redact.ts'
import { offerSupportUploadBeforeAi, SUPPORT_UPLOAD_PROMPT, supportUploadConfirmation } from '../src/support/support-upload-prompt.ts'

function t(name, fn) {
  try { fn(); process.stdout.write(`✓ ${name}\n`) }
  catch (e) { process.stderr.write(`✗ ${name}\n`); throw e }
}

async function ta(name, fn) {
  try { await fn(); process.stdout.write(`✓ ${name}\n`) }
  catch (e) { process.stderr.write(`✗ ${name}\n`); throw e }
}

// ── internal-log ──
// Runs before any startInternalLog call so the null-before-start contract is
// actually exercised (module state is per-process).
t('getInternalLogPath returns null before start', () => {
  assert.equal(getInternalLogPath(), null)
})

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

t('leaves ordinary text untouched', () => {
  assert.equal(redactSecrets('Build failed at step signing'), 'Build failed at step signing')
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

// ── mailto ──
t('builds a mailto url with encoded subject and body', () => {
  const url = buildMailtoUrl({ to: 'support@capgo.app', subject: 'A & B', body: 'line1\nline2' })
  assert.ok(url.startsWith('mailto:support@capgo.app?'))
  assert.ok(url.includes('subject=A%20%26%20B'))
  assert.ok(url.includes('body=line1%0Aline2'))
})

t('caps the body length and appends a truncation marker', () => {
  const long = 'x'.repeat(MAILTO_BODY_MAX + 500)
  const url = buildMailtoUrl({ to: 'support@capgo.app', subject: 's', body: long })
  const body = decodeURIComponent(url.split('body=')[1])
  assert.ok(body.length <= MAILTO_BODY_MAX)
  assert.ok(body.endsWith('…(truncated)'))
})

// ── help-menu ──
t('support is always first', () => {
  const opts = buildHelpMenuOptions({ hasBuildLog: false })
  assert.equal(opts[0].value, 'support')
})

t('AI only offered when a build log exists', () => {
  assert.ok(!buildHelpMenuOptions({ hasBuildLog: false }).some(o => o.value === 'ai'))
  assert.ok(buildHelpMenuOptions({ hasBuildLog: true }).some(o => o.value === 'ai'))
})

t('always includes retry and exit', () => {
  const values = buildHelpMenuOptions({ hasBuildLog: true }).map(o => o.value)
  assert.ok(values.includes('retry'))
  assert.ok(values.includes('exit'))
})

// ── bundle-files ──
t('writes both .log and .log.gz with identical decoded content', () => {
  const dir = join(tmpdir(), `capgo-bundle-${Date.now()}`)
  const res = writeSupportBundleFiles({ kind: 'build-init', appId: 'com.example.app', error: 'boom', logs: ['l1', 'l2'] }, dir)
  assert.ok(res)
  assert.ok(res.logPath.endsWith('.log'))
  assert.ok(res.gzPath.endsWith('.log.gz'))
  const plain = readFileSync(res.logPath, 'utf8')
  const fromGz = gunzipSync(readFileSync(res.gzPath)).toString('utf8')
  assert.equal(plain, fromGz)
  assert.ok(plain.includes('boom'))
  rmSync(dir, { recursive: true, force: true })
})

t('renderBundleWithinGzCap trims the oldest build-output lines to fit, keeping the failure tail', () => {
  const buildLines = []
  for (let i = 0; i < 5000; i++)
    buildLines.push(`build line ${i} ${'x'.repeat(48)}`)
  buildLines.push('FATAL: the real failure is right here at the very end')
  const input = {
    kind: 'build-init',
    appId: 'com.example.app',
    error: 'boom',
    sections: [
      { title: 'Build output (full)', lines: buildLines },
      { title: 'AI analysis', lines: ['keep this small section intact'] },
    ],
    logs: ['recent activity line'],
  }
  const cap = 6000 // tiny cap to force trimming without generating 10 MB of entropy
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap, `gz ${gz.length} must be at or under cap ${cap} (marker included)`)
  assert.equal(rendered, gunzipSync(gz).toString('utf8')) // .log and .log.gz stay in sync
  assert.ok(rendered.includes('FATAL: the real failure is right here at the very end'), 'failure tail kept')
  assert.ok(/omitted to fit the .* MB support upload limit/.test(rendered), 'truncation marker present')
  assert.ok(rendered.includes('boom'), 'error line preserved')
  assert.ok(rendered.includes('keep this small section intact'), 'small sections preserved')
  assert.ok(!rendered.includes('build line 0 '), 'oldest build line dropped')
})

t('renderBundleWithinGzCap fits via binary search — few gzip passes, not linear', () => {
  const buildLines = []
  for (let i = 0; i < 20000; i++)
    buildLines.push(`build line ${i} step=${i * 7} ${'x'.repeat(20)}`)
  buildLines.push('FATAL tail line')
  let passes = 0
  const { gz, rendered } = renderBundleWithinGzCap({
    kind: 'build-init', appId: 'a', error: 'boom',
    sections: [{ title: 'Build output (full)', lines: buildLines }],
  }, 6000, () => { passes++ })
  assert.ok(gz.length <= 6000, `gz ${gz.length} within cap (marker included)`)
  assert.ok(rendered.includes('FATAL tail line'), 'failure tail kept')
  // Binary search ≈ log2(n) probes; a linear 100-or-500-per-pass walk would be
  // hundreds-to-thousands. Pin that we stay tiny.
  assert.ok(passes <= 60, `expected few gzip passes, got ${passes}`)
})

t('renderBundleWithinGzCap leaves a normal bundle untouched (no marker)', () => {
  const { rendered } = renderBundleWithinGzCap({
    kind: 'build-init', appId: 'com.example.app', error: 'boom',
    sections: [{ title: 'Build output (full)', lines: ['line a', 'line b', 'line c'] }],
  })
  assert.ok(rendered.includes('line a') && rendered.includes('line c'))
  assert.ok(!/omitted to fit/.test(rendered), 'no marker when under cap')
})

t('renderBundleWithinGzCap terminates + degrades when non-trimmable content alone exceeds the cap', () => {
  // A giant AI-analysis section (never trimmed) bigger than a tiny cap: the trimmer
  // empties the build output, can't get under, and returns WITHOUT looping forever.
  const ai = Array.from({ length: 4000 }, (_, i) => `ai reasoning line ${i} step=${i * 13}`)
  let passes = 0
  const { gz } = renderBundleWithinGzCap({
    kind: 'build-init', appId: 'a', error: 'boom',
    sections: [
      { title: 'Build output (full)', lines: ['only', 'a', 'few', 'build', 'lines'] },
      { title: 'AI analysis', lines: ai },
    ],
  }, 1000, () => { passes++ }) // cap below the AI section's own size → unfittable
  // It returns (no hang); the result is simply still over cap → caller's upload
  // falls back to attach. Pin termination with a tiny, bounded pass count.
  assert.ok(gz.length > 1000, 'cannot fit when the untrimmable section alone exceeds the cap')
  assert.ok(passes <= 60, `must still terminate in few passes, got ${passes}`)
})

function normalizeGeneratedLine(text) {
  return text.replace(/^Generated: .*$/m, 'Generated: <ts>')
}

t('renderBundleWithinGzCap under-cap redacts identically to whole-text redactSecrets with exact round-trip', () => {
  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'failed with Authorization: Bearer TOPSECRET999',
    sections: [{
      title: 'Build output (full)',
      lines: [
        'step 1 capg_1234567890abcdef',
        '-----BEGIN PRIVATE KEY-----',
        'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC',
        '-----END PRIVATE KEY-----',
        'step 2 done',
      ],
    }],
    logs: ['log line password=supersecretvalue'],
  }
  const snapshot = JSON.stringify(input)
  const { rendered, gz } = renderBundleWithinGzCap(input)
  assert.equal(JSON.stringify(input), snapshot, 'input must not be mutated')
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)
  assert.equal(
    normalizeGeneratedLine(rendered),
    normalizeGeneratedLine(redactSecrets(renderOnboardingSupportBundle(input))),
  )
  assert.ok(!rendered.includes('TOPSECRET999'))
  assert.ok(!rendered.includes('capg_1234567890abcdef'))
  assert.ok(!rendered.includes('MIIEvQIBADAN'))
  assert.ok(!rendered.includes('supersecretvalue'))
})

t('renderBundleWithinGzCap over-cap preserves multi-line PEM redaction across chunk boundaries with exact parity', () => {
  // Build ~140 KB of build output with multi-line PEM blocks placed every ~2 KB
  // so several PEM blocks straddle 8 KB–24 KB chunk boundaries.
  const buildLines = []
  let x = 987654321
  for (let i = 0; i < 1600; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    const rand = x.toString(36).padStart(7, '0')
    if (i % 30 === 10) {
      buildLines.push(`-----BEGIN PRIVATE KEY-----`)
      buildLines.push(`SECRET_PEM_BODY_${i}_LINE1_${rand}_AAAAAAAAAAAA`)
      buildLines.push(`SECRET_PEM_BODY_${i}_LINE2_${rand}_BBBBBBBBBBBB`)
      buildLines.push(`SECRET_PEM_BODY_${i}_LINE3_${rand}_CCCCCCCCCCCC`)
      buildLines.push(`-----END PRIVATE KEY-----`)
    }
    else if (i % 30 === 20) {
      buildLines.push(`{"private_key": "-----BEGIN RSA PRIVATE KEY-----`)
      buildLines.push(`SECRET_JSON_PEM_${i}_${rand}`)
      buildLines.push(`-----END RSA PRIVATE KEY-----"}`)
    }
    else if (i % 25 === 0) {
      buildLines.push(`line ${i} Authorization: Bearer BEARER_SECRET_${i}_${rand} capg_ABCDEF12345678`)
    }
    else {
      buildLines.push(`compile step ${i} hash=${rand} path=/app/src/Module_${i}_${rand}.swift`)
    }
  }
  buildLines.push('FATAL: final xcodebuild error line')

  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'xcodebuild failed',
    sections: [
      { title: 'Build output (full)', lines: buildLines },
      { title: 'AI analysis', lines: ['Verify signing certificate.'] },
    ],
    logs: ['recent log entry'],
  }
  const cap = 14000
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap, `gz ${gz.length} must be <= ${cap}`)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered, 'exact gunzipSync round-trip')
  assert.ok(rendered.includes('FATAL: final xcodebuild error line'), 'failure tail kept')
  assert.ok(rendered.includes('[REDACTED PRIVATE KEY]'), 'PEM blocks redacted')
  assert.ok(!rendered.includes('SECRET_PEM_BODY_'), 'no PEM body leaked across chunk boundary')
  assert.ok(!rendered.includes('SECRET_JSON_PEM_'), 'no JSON-wrapped PEM body leaked')
  assert.ok(!rendered.includes('BEARER_SECRET_'), 'no bearer token leaked')
  assert.ok(!rendered.includes('capg_ABCDEF12345678'), 'no capgo key leaked')

  // Verify exact whole-text redaction parity for the kept slice.
  const markerMatch = rendered.match(/\[\.\.\. (\d+) earlier lines omitted to fit the \d+ MB support upload limit \.\.\.\]/)
  assert.ok(markerMatch, 'expected omitted marker')
  const removed = Number(markerMatch[1])
  const expectedKeptInput = {
    ...input,
    sections: [
      { title: 'Build output (full)', lines: [markerMatch[0], ...buildLines.slice(removed)] },
      { title: 'AI analysis', lines: ['Verify signing certificate.'] },
    ],
  }
  assert.equal(
    normalizeGeneratedLine(rendered),
    normalizeGeneratedLine(redactSecrets(renderOnboardingSupportBundle(expectedKeptInput))),
    'chunked redaction must match whole-text redaction byte-for-byte',
  )
})

t('renderBundleWithinGzCap handles consecutive BEGIN1 ... BEGIN2 ... END across chunk boundary identically to whole-text redaction', () => {
  const buildLines = []
  let x = 135792468
  const randLine = (tag) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    const a = x.toString(36).padStart(7, '0')
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    const b = x.toString(36).padStart(7, '0')
    return `${tag}_${a}_${b}`
  }
  // Large prefix (> 120 KB) that exceeds cap and forces chunked trimming
  for (let i = 0; i < 2000; i++)
    buildLines.push(`dropped_${i}_${randLine('p')}_${randLine('q')}`)
  // Keep BEGIN1 in an earlier kept chunk (~25 KB before BEGIN2..END) while
  // chunkTargetChars = cap * 2 = 24 KB splits them into separate chunks.
  buildLines.push('-----BEGIN PRIVATE KEY-----')
  buildLines.push('BETWEEN_BEGIN1_AND_BEGIN2_SECRET_PAYLOAD')
  for (let i = 0; i < 320; i++)
    buildLines.push(`mid_${i}_${'y'.repeat(70)}`)
  buildLines.push('-----BEGIN RSA PRIVATE KEY-----')
  buildLines.push('INSIDE_BEGIN2_SECRET_PAYLOAD')
  buildLines.push('-----END RSA PRIVATE KEY-----')
  for (let i = 0; i < 40; i++)
    buildLines.push(`tail_${i}_${randLine('t')}`)

  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: buildLines }],
  }
  const cap = 12000
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap, `gz ${gz.length} must be <= ${cap}`)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)
  assert.ok(!rendered.includes('BETWEEN_BEGIN1_AND_BEGIN2_SECRET_PAYLOAD'), 'text between BEGIN1 and END must be redacted')
  assert.ok(!rendered.includes('INSIDE_BEGIN2_SECRET_PAYLOAD'))

  const markerMatch = rendered.match(/\[\.\.\. (\d+) earlier lines omitted to fit the \d+ MB support upload limit \.\.\.\]/)
  assert.ok(markerMatch)
  const removed = Number(markerMatch[1])
  assert.ok(removed <= 2000, `expected BEGIN1 (at index 2000) to be retained, got removed=${removed}`)
  const expected = redactSecrets(renderOnboardingSupportBundle({
    ...input,
    sections: [{ title: 'Build output (full)', lines: [markerMatch[0], ...buildLines.slice(removed)] }],
  }))
  assert.equal(normalizeGeneratedLine(rendered), normalizeGeneratedLine(expected))
})

t('renderBundleWithinGzCap respects trim priority (Build output -> Recent logs -> Internal log) and never mutates input', () => {
  let x = 246813579
  const makeLines = (prefix, count) => Array.from({ length: count }, (_, i) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return `${prefix}_${i}_${x.toString(36).padStart(7, '0')}_${'q'.repeat(30)}`
  })
  const buildLines = makeLines('build', 600)
  const recentLogs = makeLines('recent', 600)
  const internalLines = makeLines('internal', 40)
  const input = {
    kind: 'build-init',
    appId: 'com.example.app',
    error: 'boom',
    sections: [
      { title: 'Build output (full)', lines: buildLines },
      { title: 'Internal log', lines: internalLines },
    ],
    logs: recentLogs,
  }
  const beforeJson = JSON.stringify(input)
  // Large enough for Internal log + partial Recent logs, too small for Build output.
  const cap = 5000
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.equal(JSON.stringify(input), beforeJson, 'must not mutate input')
  assert.ok(gz.length <= cap, `gz ${gz.length} must be <= ${cap}`)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)
  // Build output should be completely omitted (all 600 lines)
  assert.ok(rendered.includes('[... 600 earlier lines omitted to fit'), 'Build output trimmed first and completely emptied')
  // Recent logs should keep its tail and drop its front
  assert.ok(rendered.includes(recentLogs[recentLogs.length - 1]), 'Recent logs tail preserved')
  assert.ok(!rendered.includes(`${recentLogs[0]}\n`), 'Recent logs oldest lines trimmed')
  // Internal log should remain completely intact
  assert.ok(rendered.includes(internalLines[0]), 'Internal log kept intact when Recent logs trimming suffices')
  assert.ok(rendered.includes(internalLines[internalLines.length - 1]))
})

t('renderBundleWithinGzCap keeps large-raw but under-cap bundle intact without omission marker', () => {
  // > 64 KB raw so it enters the chunked path, but highly compressible so it fits under cap without trimming.
  const buildLines = Array.from({ length: 2500 }, (_, i) => `repetitive log line number ${i} ${'a'.repeat(50)}`)
  const input = {
    kind: 'build-init',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: buildLines }],
  }
  const cap = 50000
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)
  assert.ok(!/omitted to fit/.test(rendered), 'no omission marker when bundle fits under cap')
  assert.ok(rendered.includes('repetitive log line number 0 '))
  assert.ok(rendered.includes('repetitive log line number 2499 '))
})

// Parse RFC 1952 gzip members sequentially to verify a buffer contains exactly
// one standard gzip member (Cloudflare Workers' DecompressionStream('gzip') on
// the builder support-log upload endpoint rejects multi-member gzip with 415).
function countGzipMembers(buf) {
  let offset = 0
  let members = 0
  while (offset < buf.length) {
    assert.ok(
      offset + 10 <= buf.length && buf[offset] === 0x1f && buf[offset + 1] === 0x8b && buf[offset + 2] === 0x08,
      `invalid gzip member header at offset ${offset}`,
    )
    const flg = buf[offset + 3]
    let pos = offset + 10
    if (flg & 0x04) {
      const xlen = buf.readUInt16LE(pos)
      pos += 2 + xlen
    }
    if (flg & 0x08) {
      while (buf[pos] !== 0)
        pos += 1
      pos += 1
    }
    if (flg & 0x10) {
      while (buf[pos] !== 0)
        pos += 1
      pos += 1
    }
    if (flg & 0x02)
      pos += 2
    const inflated = inflateRawSync(buf.subarray(pos), { info: true })
    assert.equal(typeof inflated.engine?.bytesWritten, 'number', 'zlib engine.bytesWritten must be available')
    offset = pos + inflated.engine.bytesWritten + 8 // 4-byte CRC32 + 4-byte ISIZE
    assert.ok(offset <= buf.length, `truncated gzip trailer at offset ${offset}`)
    members += 1
  }
  return members
}

async function gunzipWithDecompressionStream(buf) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))
  return await new Response(stream).text()
}

await ta('renderBundleWithinGzCap always emits a single RFC 1952 gzip member decodable by DecompressionStream', async () => {
  // Sanity-check our member counter distinguishes multi-member concatenated gzip.
  assert.equal(countGzipMembers(Buffer.concat([gzipSync('part1'), gzipSync('part2')])), 2)

  // 1) Large (> 10 MB raw, under 10 MB gz) bundle — previously multi-member & rejected with 415.
  const largeUnderCapLines = Array.from({ length: 120_000 }, (_, i) => `compile step ${i} ${'a'.repeat(100)}`)
  const largeUnderCap = renderBundleWithinGzCap({
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'xcodebuild failed',
    sections: [
      { title: 'Build output (full)', lines: largeUnderCapLines },
      { title: 'AI analysis', lines: ['Check signing certificate.'] },
    ],
    logs: ['recent log line'],
  })
  assert.equal(countGzipMembers(largeUnderCap.gz), 1, 'large under-cap bundle must be a single gzip member')
  assert.equal(await gunzipWithDecompressionStream(largeUnderCap.gz), largeUnderCap.rendered)
  assert.equal(gunzipSync(largeUnderCap.gz).toString('utf8'), largeUnderCap.rendered)

  // 2) Over-cap trimmed bundle (large > 600 KB raw so it also exercises tail-over-cap fast skip).
  let x = 314159265
  const rand = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x.toString(36).padStart(7, '0')
  }
  const largeOverCapLines = Array.from({ length: 8000 }, (_, i) => `step ${i} "${rand()}" ${rand()} ${rand()} ${rand()} ${rand()} ${rand()} ${rand()}`)
  largeOverCapLines.push('FATAL: single-member tail error')
  const overCap = renderBundleWithinGzCap({
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: largeOverCapLines }],
    logs: ['recent log line'],
  }, 16_000)
  assert.ok(overCap.gz.length <= 16_000, `gz ${overCap.gz.length} must fit cap`)
  assert.equal(countGzipMembers(overCap.gz), 1, 'over-cap trimmed bundle must be a single gzip member')
  assert.equal(await gunzipWithDecompressionStream(overCap.gz), overCap.rendered)
  assert.equal(gunzipSync(overCap.gz).toString('utf8'), overCap.rendered)
  assert.ok(overCap.rendered.includes('FATAL: single-member tail error'))
})

t('renderBundleWithinGzCap redacts cross-line secrets and cross-section PEM blocks identically to whole-text redactSecrets', () => {
  let x = 271828182
  const rand = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x.toString(36).padStart(7, '0')
  }
  // Over-cap build log placing every multi-line secret pattern inside the kept tail
  // plus a PEM block starting at the end of Build output and closing in Internal log.
  const buildLines = Array.from({ length: 2200 }, (_, i) => `prefix_${i}_${rand()}_${rand()}_${rand()}_${rand()}`)
  buildLines.push(
    'password:',
    'NEXT_LINE_PASSWORD_SECRET_999',
    'Authorization: Bearer',
    'NEXT_LINE_BEARER_TOKEN_888',
    '"client_secret":',
    '"NEXT_LINE_CLIENT_SECRET_777"',
    '"p8": "MULTILINE_P8_PART1_666',
    'MULTILINE_P8_PART2_666"',
    '-----BEGIN PRIVATE KEY-----',
    'CROSS_SECTION_PEM_BODY_IN_BUILD_OUTPUT',
  )
  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [
      { title: 'Build output (full)', lines: buildLines },
      { title: 'Internal log', lines: ['CROSS_SECTION_PEM_BODY_IN_INTERNAL_LOG', '-----END PRIVATE KEY-----', 'internal tail intact'] },
    ],
  }
  const cap = 16_000
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap, `gz ${gz.length} must fit cap ${cap}`)
  assert.equal(countGzipMembers(gz), 1)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)

  assert.ok(!rendered.includes('NEXT_LINE_PASSWORD_SECRET_999'), 'cross-line password must be redacted')
  assert.ok(!rendered.includes('NEXT_LINE_BEARER_TOKEN_888'), 'cross-line bearer token must be redacted')
  assert.ok(!rendered.includes('NEXT_LINE_CLIENT_SECRET_777'), 'cross-line JSON client_secret must be redacted')
  assert.ok(!rendered.includes('MULTILINE_P8_PART1_666'), 'multi-line quoted p8 part 1 must be redacted')
  assert.ok(!rendered.includes('MULTILINE_P8_PART2_666'), 'multi-line quoted p8 part 2 must be redacted')
  assert.ok(!rendered.includes('CROSS_SECTION_PEM_BODY_IN_BUILD_OUTPUT'), 'cross-section PEM body in Build output must be redacted')
  assert.ok(!rendered.includes('CROSS_SECTION_PEM_BODY_IN_INTERNAL_LOG'), 'cross-section PEM body in Internal log must be redacted')
  assert.ok(rendered.includes('internal tail intact'), 'text after cross-section PEM end preserved')

  const markerMatch = rendered.match(/\[\.\.\. (\d+) earlier lines omitted to fit the \d+ MB support upload limit \.\.\.\]/)
  assert.ok(markerMatch, 'expected omitted marker')
  const removed = Number(markerMatch[1])
  assert.ok(removed < 2200, `expected kept tail to include cross-line secrets, got removed=${removed}`)
  const expectedKeptInput = {
    ...input,
    sections: [
      { title: 'Build output (full)', lines: [markerMatch[0], ...buildLines.slice(removed)] },
      input.sections[1],
    ],
  }
  assert.equal(
    normalizeGeneratedLine(rendered),
    normalizeGeneratedLine(redactSecrets(renderOnboardingSupportBundle(expectedKeptInput))),
    'redacted output must match whole-text redactSecrets byte-for-byte',
  )
})

t('renderBundleWithinGzCap does not falsely trim when a large PEM block collapses under cap after redaction', () => {
  let x = 112233445
  const rand = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x.toString(36).padStart(7, '0')
  }
  // > 600 KB raw high-entropy payload wrapped in a PEM block: raw gz is ~300 KB
  // (> cap), but after redactSecrets() the entire PEM collapses to 22 bytes so
  // the full bundle fits under cap WITHOUT trimming any lines.
  const buildLines = [
    'first line kept intact',
    '-----BEGIN PRIVATE KEY-----',
    ...Array.from({ length: 8000 }, (_, i) => `${i}_${rand()}_${rand()}_${rand()}_${rand()}_${rand()}_${rand()}_${rand()}_${rand()}`),
    '-----END PRIVATE KEY-----',
    'last line kept intact',
  ]
  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: buildLines }],
  }
  const cap = 20_000
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap)
  assert.equal(countGzipMembers(gz), 1)
  assert.ok(!/omitted to fit/.test(rendered), 'must not trim when redacted bundle already fits under cap')
  assert.ok(rendered.includes('first line kept intact'))
  assert.ok(rendered.includes('last line kept intact'))
  assert.ok(rendered.includes('[REDACTED PRIVATE KEY]'))
  assert.equal(
    normalizeGeneratedLine(rendered),
    normalizeGeneratedLine(redactSecrets(renderOnboardingSupportBundle(input))),
  )
})

t('renderBundleWithinGzCap never leaks secrets when trim cuts land on any line inside multi-line PEM, JSON-PEM, or cross-line secrets', () => {
  // 1) Small targeted bundle (resolution = 1) sweeping tight byte caps across every
  // line offset (lines 1, 2, 3, 4) of a 5-line PEM block, a JSON-wrapped PEM block,
  // and cross-line key/value secrets so the search is forced to probe inside each.
  const pemLines = [
    'pre_line_0 ' + 'p0_'.repeat(30),
    'pre_line_1 ' + 'p1_'.repeat(30),
    '-----BEGIN PRIVATE KEY-----',
    'SECRET_PEM_BODY_LINE_1_SHOULD_NEVER_LEAK_' + 'a1_'.repeat(20),
    'SECRET_PEM_BODY_LINE_2_SHOULD_NEVER_LEAK_' + 'b2_'.repeat(20),
    'SECRET_PEM_BODY_LINE_3_SHOULD_NEVER_LEAK_' + 'c3_'.repeat(20),
    '-----END PRIVATE KEY-----',
    'password:',
    'SECRET_CROSSLINE_PASSWORD_SHOULD_NEVER_LEAK',
    'Authorization: Bearer',
    'SECRET_CROSSLINE_BEARER_SHOULD_NEVER_LEAK',
    '"client_secret":',
    '"SECRET_CROSSLINE_CLIENT_SHOULD_NEVER_LEAK"',
    '{"private_key": "-----BEGIN RSA PRIVATE KEY-----',
    'SECRET_JSON_PEM_BODY_SHOULD_NEVER_LEAK',
    '-----END RSA PRIVATE KEY-----"}',
    '{"p8": "SECRET_MULTILINE_P8_L1_SHOULD_NEVER_LEAK',
    'SECRET_MULTILINE_P8_L2_SHOULD_NEVER_LEAK',
    'SECRET_MULTILINE_P8_L3_SHOULD_NEVER_LEAK"}',
    'tail_ok_line_final',
  ]
  const targetedInput = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: pemLines }],
  }
  const forbiddenTokens = [
    'SECRET_PEM_BODY_',
    'SECRET_CROSSLINE_PASSWORD_',
    'SECRET_CROSSLINE_BEARER_',
    'SECRET_CROSSLINE_CLIENT_',
    'SECRET_JSON_PEM_BODY_',
    'SECRET_MULTILINE_P8_',
  ]
  const fullSmallGz = renderBundleWithinGzCap(targetedInput, 1024 * 1024).gz.length
  const emptySmallGz = renderBundleWithinGzCap({
    ...targetedInput,
    sections: [{ title: 'Build output (full)', lines: ['[... 20 earlier lines omitted to fit the 0 MB support upload limit ...]'] }],
  }, 1024 * 1024).gz.length
  for (let cap = emptySmallGz; cap <= fullSmallGz + 20; cap += 5) {
    const { rendered, gz } = renderBundleWithinGzCap(targetedInput, cap)
    assert.ok(gz.length <= cap, `targeted cap=${cap}: gz=${gz.length} > cap`)
    assert.equal(gunzipSync(gz).toString('utf8'), rendered)
    for (const token of forbiddenTokens)
      assert.ok(!rendered.includes(token), `leaked ${token} at targeted cap=${cap}`)
    const m = rendered.match(/\[\.\.\. (\d+) earlier lines omitted to fit the \d+ MB support upload limit \.\.\.\]/)
    if (m) {
      const removed = Number(m[1])
      const expected = redactSecrets(renderOnboardingSupportBundle({
        ...targetedInput,
        sections: [{ title: 'Build output (full)', lines: [m[0], ...pemLines.slice(removed)] }],
      }))
      assert.equal(normalizeGeneratedLine(rendered), normalizeGeneratedLine(expected), `parity at cap=${cap} removed=${removed}`)
    }
  }

  // 2) Larger bundle sweeping caps across the 14 KB ± 30% range (reproduces the
  // Linux vs macOS zlib size drift that previously landed cuts mid-PEM).
  let x = 987654321
  const rand = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x.toString(36).padStart(7, '0')
  }
  const largeLines = []
  for (let i = 0; i < 1600; i++) {
    const r = rand()
    if (i % 30 === 10) {
      largeLines.push(
        '-----BEGIN PRIVATE KEY-----',
        `SECRET_PEM_BODY_${i}_L1_${r}_AAAAAAAAAAAA`,
        `SECRET_PEM_BODY_${i}_L2_${r}_BBBBBBBBBBBB`,
        `SECRET_PEM_BODY_${i}_L3_${r}_CCCCCCCCCCCC`,
        '-----END PRIVATE KEY-----',
      )
    }
    else if (i % 30 === 20) {
      largeLines.push(
        '{"private_key": "-----BEGIN RSA PRIVATE KEY-----',
        `SECRET_JSON_PEM_BODY_${i}_${r}`,
        '-----END RSA PRIVATE KEY-----"}',
      )
    }
    else {
      largeLines.push(`compile step ${i} hash=${r} path=/app/src/Module_${i}_${r}.swift`)
    }
  }
  const largeInput = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'xcodebuild failed',
    sections: [{ title: 'Build output (full)', lines: largeLines }],
  }
  for (let cap = 10_000; cap <= 20_000; cap += 250) {
    const { rendered, gz } = renderBundleWithinGzCap(largeInput, cap)
    assert.ok(gz.length <= cap, `large cap=${cap}: gz=${gz.length} > cap`)
    assert.equal(countGzipMembers(gz), 1)
    assert.equal(gunzipSync(gz).toString('utf8'), rendered)
    assert.ok(!rendered.includes('SECRET_PEM_BODY_'), `leaked PEM body at cap=${cap}`)
    assert.ok(!rendered.includes('SECRET_JSON_PEM_BODY_'), `leaked JSON PEM body at cap=${cap}`)
  }

  // 3) Cross-section PEMs must never leak even when Build output is completely omitted
  // or when a PEM starts in the error header and closes inside Build output.
  const crossBuildToInternal = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [
      {
        title: 'Build output (full)',
        lines: [
          ...Array.from({ length: 400 }, (_, i) => `b_${i}_${rand()}_${'z'.repeat(40)}`),
          '-----BEGIN PRIVATE KEY-----',
          'SECRET_CROSS_SECTION_BUILD_PART',
        ],
      },
      {
        title: 'Internal log',
        lines: ['SECRET_CROSS_SECTION_INTERNAL_PART', '-----END PRIVATE KEY-----', 'internal_tail_kept'],
      },
    ],
  }
  for (const cap of [500, 1200, 4000]) {
    const { rendered, gz } = renderBundleWithinGzCap(crossBuildToInternal, cap)
    assert.equal(gunzipSync(gz).toString('utf8'), rendered)
    assert.ok(!rendered.includes('SECRET_CROSS_SECTION_BUILD_PART'), `cross-section build leak at cap=${cap}`)
    assert.ok(!rendered.includes('SECRET_CROSS_SECTION_INTERNAL_PART'), `cross-section internal leak at cap=${cap}`)
  }

  const crossHeaderToBuild = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: '-----BEGIN PRIVATE KEY-----',
    sections: [{
      title: 'Build output (full)',
      lines: [
        'SECRET_HEADER_TO_BUILD_PART',
        '-----END PRIVATE KEY-----',
        ...Array.from({ length: 400 }, (_, i) => `h_${i}_${rand()}_${'y'.repeat(40)}`),
      ],
    }],
  }
  for (const cap of [600, 1500, 4000]) {
    const { rendered, gz } = renderBundleWithinGzCap(crossHeaderToBuild, cap)
    assert.equal(gunzipSync(gz).toString('utf8'), rendered)
    assert.ok(!rendered.includes('SECRET_HEADER_TO_BUILD_PART'), `header->build leak at cap=${cap}`)
  }
})

t('renderBundleWithinGzCap does not falsely trim when a huge multi-line quoted secret collapses under cap after redaction', () => {
  let x = 42
  const hex = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return x.toString(16).padStart(8, '0')
  }
  // > 2 MB raw high-entropy multi-line quoted JSON `"p8"` value after 60k short lines:
  // raw gz would exceed 2 MB, but after redaction the entire quoted value collapses to
  // `[REDACTED]` so the full bundle fits easily under the 2 MB cap with zero lines dropped.
  const buildLines = []
  for (let i = 0; i < 60_000; i++)
    buildLines.push(`short line ${i}`)
  buildLines.push('{"p8": "')
  for (let i = 0; i < 65_500; i++)
    buildLines.push(`${hex()}${hex()}${hex()}${hex()}${hex()}${hex()}${hex()}${hex()}`)
  buildLines.push('"}')

  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: buildLines }],
  }
  const cap = 2 * 1024 * 1024
  const { rendered, gz } = renderBundleWithinGzCap(input, cap)
  assert.ok(gz.length <= cap, `gz ${gz.length} must fit cap ${cap}`)
  assert.equal(countGzipMembers(gz), 1)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)
  assert.ok(!/omitted to fit/.test(rendered), 'must not trim when redacted bundle fits under cap')
  assert.ok(rendered.includes('short line 0'))
  assert.ok(rendered.includes('short line 59999'))
  assert.ok(rendered.includes('"p8": "[REDACTED]"'))
  assert.equal(
    normalizeGeneratedLine(rendered),
    normalizeGeneratedLine(redactSecrets(renderOnboardingSupportBundle(input))),
  )
})

await ta('renderOnboardingSupportBundle and renderBundleWithinGzCap handle 220k+ lines without RangeError on Node and Bun', async () => {
  // 220k lines exceeds V8/Node's ~125k function-argument spread limit (`Array.push(...items)`).
  const manyLines = Array.from({ length: 220_000 }, (_, i) => `line ${i} ok`)
  const input = {
    kind: 'build-request',
    appId: 'com.example.app',
    error: 'boom',
    sections: [{ title: 'Build output (full)', lines: manyLines }],
    logs: manyLines,
  }
  const plain = renderOnboardingSupportBundle(input)
  assert.ok(plain.includes('line 0 ok'))
  assert.ok(plain.includes('line 219999 ok'))
  const { rendered, gz } = renderBundleWithinGzCap(input)
  assert.equal(countGzipMembers(gz), 1)
  assert.equal(gunzipSync(gz).toString('utf8'), rendered)
  assert.ok(rendered.includes('line 219999 ok'))

  // When running under Bun (as in `bun run test:support`), also execute the same
  // 220k-line check inside a real Node.js process so V8's argument-spread stack limit
  // is genuinely exercised in CI.
  if (typeof globalThis.Bun !== 'undefined') {
    const tmpDir = mkdtempSync(join(tmpdir(), 'capgo-node-220k-'))
    try {
      const entry = fileURLToPath(new URL('../src/onboarding-support.ts', import.meta.url))
      const buildRes = await globalThis.Bun.build({
        entrypoints: [entry],
        outdir: tmpDir,
        target: 'node',
        format: 'esm',
      })
      assert.ok(buildRes.success, 'failed to bundle onboarding-support.ts for Node check')
      const runnerPath = join(tmpDir, 'check.mjs')
      writeFileSync(
        runnerPath,
        [
          'import assert from "node:assert/strict";',
          'import { gunzipSync } from "node:zlib";',
          'import { renderBundleWithinGzCap, renderOnboardingSupportBundle } from "./onboarding-support.js";',
          'const lines = Array.from({ length: 220_000 }, (_, i) => `node line ${i}`);',
          'const input = { kind: "build-request", appId: "a", error: "e", sections: [{ title: "Build output (full)", lines }], logs: lines };',
          'const raw = renderOnboardingSupportBundle(input);',
          'assert.ok(raw.includes("node line 219999"));',
          'const { rendered, gz } = renderBundleWithinGzCap(input);',
          'assert.equal(gunzipSync(gz).toString("utf8"), rendered);',
          'assert.ok(rendered.includes("node line 219999"));',
        ].join('\n'),
        'utf8',
      )
      execFileSync('node', [runnerPath], { stdio: 'pipe' })
    }
    finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }
})

// ── contact ──
{
  function makeDeps(overrides = {}) {
    resetSupportUploadCacheForTests() // each test starts with a clean per-run upload cache
    const calls = { copied: [], opened: [], revealed: [], printed: [], confirmedWith: [] }
    const deps = {
      subject: 'Capgo Builder support',
      body: 'hello',
      confirm: async (_msg, logPath) => { calls.confirmedWith.push(logPath); return true },
      buildFiles: () => ({ logPath: '/x/b.log', gzPath: '/x/b.log.gz' }),
      copyPath: (p) => { calls.copied.push(p); return true },
      reveal: (p) => { calls.revealed.push(p) },
      openUrl: async (u) => { calls.opened.push(u) },
      print: (m) => { calls.printed.push(m) },
      ...overrides,
    }
    return { deps, calls }
  }

  await ta('cancels without writing/opening when confirm is false', async () => {
    const { deps, calls } = makeDeps({ confirm: async () => false })
    const result = await contactSupport(deps)
    assert.equal(result, 'cancelled')
    assert.equal(calls.opened.length, 0)
    assert.equal(calls.copied.length, 0)
  })

  await ta('copies the GZIPPED path (not the plain .log)', async () => {
    const { deps, calls } = makeDeps()
    await contactSupport(deps)
    assert.deepEqual(calls.copied, ['/x/b.log.gz'])
  })

  await ta('opens a mailto: to support@capgo.app and prints instructions', async () => {
    const { deps, calls } = makeDeps()
    const result = await contactSupport(deps)
    assert.equal(result, 'opened')
    assert.ok(calls.opened[0].startsWith('mailto:support@capgo.app?'))
    assert.ok(decodeURIComponent(calls.opened[0]).includes('/x/b.log.gz')) // path is in the email body
    assert.ok(calls.printed.some(m => m.includes('support@capgo.app')))
  })

  await ta('returns failed when files cannot be written', async () => {
    const { deps } = makeDeps({ buildFiles: () => null })
    assert.equal(await contactSupport(deps), 'failed')
  })

  await ta('builds the bundle BEFORE confirm and passes the .log path for inspection', async () => {
    const order = []
    const { deps, calls } = makeDeps({
      buildFiles: () => { order.push('build'); return { logPath: '/x/b.log', gzPath: '/x/b.log.gz' } },
      confirm: async (_m, logPath) => { order.push('confirm'); calls.confirmedWith.push(logPath); return true },
    })
    await contactSupport(deps)
    assert.deepEqual(order.slice(0, 2), ['build', 'confirm']) // bundle exists before we ask
    assert.deepEqual(calls.confirmedWith, ['/x/b.log']) // readable path handed to the confirm
  })

  await ta('upload success: link in email body, no clipboard/reveal/attach text', async () => {
    const uploads = []
    const { deps, calls } = makeDeps({
      upload: async (gzPath) => { uploads.push(gzPath); return { id: 'a'.repeat(64), url: 'https://api.capgo.app/builder_support_logs/' + 'a'.repeat(64) } },
    })
    const result = await contactSupport(deps)
    assert.equal(result, 'opened')
    assert.deepEqual(uploads, ['/x/b.log.gz']) // uploads the gzip
    const body = decodeURIComponent(calls.opened[0])
    assert.ok(body.includes('builder_support_logs/' + 'a'.repeat(64))) // download link in the email
    assert.ok(!body.includes('Please attach')) // send-ready, no attach instructions
    assert.equal(calls.copied.length, 0) // no clipboard needed
    assert.equal(calls.revealed.length, 0) // no Finder reveal needed
    assert.ok(calls.printed.some(m => m.includes('press Send')))
  })

  await ta('upload failure degrades to the manual attach flow', async () => {
    const { deps, calls } = makeDeps({ upload: async () => null })
    const result = await contactSupport(deps)
    assert.equal(result, 'opened')
    assert.deepEqual(calls.copied, ['/x/b.log.gz']) // clipboard fallback kicks in
    assert.ok(decodeURIComponent(calls.opened[0]).includes('Please attach')) // attach instructions back
  })

  await ta('logs link survives body truncation (long error text)', async () => {
    const url = 'https://api.capgo.app/builder_support_logs/' + 'b'.repeat(64)
    const { deps, calls } = makeDeps({
      body: 'Error: ' + 'x'.repeat(5000), // way past the mailto body cap
      upload: async () => ({ id: 'b'.repeat(64), url }),
    })
    await contactSupport(deps)
    const body = decodeURIComponent(calls.opened[0].split('body=')[1])
    assert.ok(body.endsWith(url)) // the link is NEVER truncated away
    assert.ok(body.includes('…(truncated)')) // the long prefix is what got cut
  })

  await ta('attach path survives body truncation in the fallback flow', async () => {
    const { deps, calls } = makeDeps({ body: 'Error: ' + 'y'.repeat(5000) })
    await contactSupport(deps)
    const body = decodeURIComponent(calls.opened[0].split('body=')[1])
    assert.ok(body.includes('/x/b.log.gz')) // attach path preserved despite truncation
  })

  await ta('upload failure is announced, not silent', async () => {
    const { deps, calls } = makeDeps({ upload: async () => null })
    await contactSupport(deps)
    assert.ok(calls.printed.some(m => m.includes('upload to Capgo failed')))
  })

  await ta('repeat Email support reuses the first upload — no second upload, no rate-limit hit', async () => {
    const url = 'https://api.capgo.app/builder_support_logs/' + 'c'.repeat(64)
    const uploads = []
    const { deps, calls } = makeDeps({ // makeDeps resets the cache once, at the start
      upload: async (gz) => { uploads.push(gz); return { id: 'c'.repeat(64), url } },
    })
    await contactSupport(deps) // first click → uploads
    await contactSupport(deps) // second click → must REUSE, not upload again
    assert.equal(uploads.length, 1) // uploaded exactly once for the whole run
    assert.equal(calls.opened.length, 2) // but a mail was opened both times
    assert.ok(decodeURIComponent(calls.opened[0]).includes('c'.repeat(64)))
    assert.ok(decodeURIComponent(calls.opened[1]).includes('c'.repeat(64))) // same link reused
    assert.ok(calls.printed.some(m => m.includes('reusing the logs you already uploaded')))
  })

  await ta('confirm copy discloses the upload + 30-day retention when uploading', async () => {
    let confirmMsg = ''
    const { deps } = makeDeps({
      confirm: async (msg) => { confirmMsg = msg; return false },
      upload: async () => null,
    })
    await contactSupport(deps)
    assert.ok(confirmMsg.includes('upload your logs to Capgo support'))
    assert.ok(confirmMsg.includes('kept 30 days'))
    assert.ok(!confirmMsg.includes('save your logs locally')) // no misleading "save locally" wording
  })
}

// ── upload-prompt ──
{
  // Covers the ADDITIVE "also upload logs to Capgo support?" gate that now runs
  // before AI analysis on a failed build (both the post-onboarding clack menu and
  // the onboarding Ink flow). The gate is upload-only: it never composes a mailto.

  const MOCK_UPLOAD_URL = `https://api.capgo.app/builder_support_logs/${'a'.repeat(64)}`

  function makeDeps(overrides = {}) {
    const calls = { confirmed: [], built: 0, uploaded: [], printed: [] }
    const deps = {
      confirm: async (msg) => { calls.confirmed.push(msg); return true },
      buildFiles: () => { calls.built++; return { gzPath: '/x/b.log.gz' } },
      upload: async (gzPath) => { calls.uploaded.push(gzPath); return { id: 'a'.repeat(64), url: MOCK_UPLOAD_URL } },
      print: (m) => { calls.printed.push(m) },
      ...overrides,
    }
    return { deps, calls }
  }

  await ta('declining the gate does NOT build or upload anything', async () => {
    const { deps, calls } = makeDeps({ confirm: async () => false })
    const outcome = await offerSupportUploadBeforeAi(deps)
    assert.equal(outcome, 'declined')
    assert.equal(calls.built, 0)
    assert.equal(calls.uploaded.length, 0)
    assert.equal(calls.printed.length, 0) // nothing printed when declined
  })

  await ta('the gate prompt offers the additive upload and mentions email follow-up', async () => {
    let asked = ''
    const { deps } = makeDeps({ confirm: async (msg) => { asked = msg; return false } })
    await offerSupportUploadBeforeAi(deps)
    assert.equal(asked, SUPPORT_UPLOAD_PROMPT)
    assert.ok(SUPPORT_UPLOAD_PROMPT.includes('Capgo support'))
    assert.ok(/email/i.test(SUPPORT_UPLOAD_PROMPT)) // tells the user support follows up by email
  })

  await ta('accepting builds the bundle then uploads the GZIP', async () => {
    const order = []
    const { deps, calls } = makeDeps({
      buildFiles: () => { order.push('build'); return { gzPath: '/x/b.log.gz' } },
      upload: async (gz) => { order.push('upload'); calls.uploaded.push(gz); return { id: 'a'.repeat(64), url: 'u' } },
    })
    const outcome = await offerSupportUploadBeforeAi(deps)
    assert.equal(outcome, 'uploaded')
    assert.deepEqual(order, ['build', 'upload']) // bundle is written before the network upload
    assert.deepEqual(calls.uploaded, ['/x/b.log.gz'])
  })

  await ta('on upload success it prints the "support will be in touch by email" line — and no mailto', async () => {
    const { deps, calls } = makeDeps()
    await offerSupportUploadBeforeAi(deps)
    // The success line now appends a `Reference: <url>` line, so assert the
    // printed confirmation matches the helper output for the uploaded URL.
    assert.ok(calls.printed.some(m => m === supportUploadConfirmation(MOCK_UPLOAD_URL)))
    const printed = calls.printed.join('\n')
    assert.ok(/in touch by email/i.test(printed))
    assert.ok(!printed.includes('mailto:')) // upload-only — never composes mail
    assert.ok(!/press Send/i.test(printed)) // not the email flow
  })

  await ta('bundle write failure is reported and does not throw', async () => {
    const { deps, calls } = makeDeps({ buildFiles: () => null })
    const outcome = await offerSupportUploadBeforeAi(deps)
    assert.equal(outcome, 'failed')
    assert.equal(calls.uploaded.length, 0)
    assert.ok(calls.printed.length >= 1) // user is told it couldn't be sent
  })

  await ta('upload returning null degrades to "unavailable" and is announced, not silent', async () => {
    const { deps, calls } = makeDeps({ upload: async () => null })
    const outcome = await offerSupportUploadBeforeAi(deps)
    assert.equal(outcome, 'unavailable')
    assert.ok(calls.printed.some(m => /unavailable|couldn'?t|could not/i.test(m)))
  })

  await ta('an upload that throws is swallowed (best-effort) and never breaks the AI flow', async () => {
    const { deps } = makeDeps({ upload: async () => { throw new Error('network down') } })
    const outcome = await offerSupportUploadBeforeAi(deps)
    assert.equal(outcome, 'unavailable') // treated like an unavailable upload, not a crash
  })

  await ta('a confirm that throws is swallowed and treated as declined', async () => {
    const { deps, calls } = makeDeps({ confirm: async () => { throw new Error('tty gone') } })
    const outcome = await offerSupportUploadBeforeAi(deps)
    assert.equal(outcome, 'declined')
    assert.equal(calls.built, 0)
  })
}
