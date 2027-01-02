import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { test } from 'bun:test'
function ok(c, m) { if (!c) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (a !== b) throw new Error(m || `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }

const { validateAndSaveKey, getLoginState, clearSavedKey } = await import('../src/auth/session.ts')
const { resolveAccountIdentity } = await import('../src/user/whoami.ts')

test('validateAndSaveKey rejects an empty key (no write, no network)', async () => {
  let threw = false
  try { await validateAndSaveKey('') }
  catch (e) { threw = true; ok(/Missing API key/.test(e.message), `unexpected message: ${e.message}`) }
  ok(threw, 'must throw on empty key')
})

test('validateAndSaveKey(local) refuses outside a git repository', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capgo-auth-nogit-'))
  const prev = process.cwd()
  process.chdir(dir)
  try {
    let threw = false
    // A non-empty key gets past the first guard, then the .git check fires
    // BEFORE any network call — so this stays offline and deterministic.
    try { await validateAndSaveKey('not-a-real-key', { local: true }) }
    catch (e) { threw = true; ok(/git repository/i.test(e.message), `unexpected message: ${e.message}`) }
    ok(threw, 'must refuse a local save without a .git directory')
  }
  finally { process.chdir(prev) }
})

test('getLoginState detects the CAPGO_TOKEN env source without validating', async () => {
  const prev = process.env.CAPGO_TOKEN
  process.env.CAPGO_TOKEN = 'tok_unit_test_value'
  try {
    const state = await getLoginState()
    eq(state.loggedIn, true, 'an env token means logged in')
    eq(state.source, 'env', 'source should be env')
  }
  finally {
    if (prev === undefined) delete process.env.CAPGO_TOKEN
    else process.env.CAPGO_TOKEN = prev
  }
})

test('clearSavedKey(local) removes ./.capgo and is idempotent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'capgo-auth-clear-'))
  const prev = process.cwd()
  process.chdir(dir)
  try {
    eq((await clearSavedKey({ local: true })).cleared, false, 'nothing to clear yet')
    writeFileSync('.capgo', 'some-key\n')
    eq((await clearSavedKey({ local: true })).cleared, true, 'removes the existing local key')
    eq((await clearSavedKey({ local: true })).cleared, false, 'idempotent after removal')
  }
  finally { process.chdir(prev) }
})

test('account identity reads userId and email from private/cli/identity', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes('/private/config'))
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url.includes('/private/cli/identity'))
      return new Response(JSON.stringify({ userId: 'user-1', email: 'account@example.com' }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const result = await resolveAccountIdentity('test-key')
    eq(result.userId, 'user-1')
    eq(result.email, 'account@example.com')
  }
  finally {
    globalThis.fetch = originalFetch
  }
})

test('account identity rejects missing email', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url.includes('/private/config'))
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url.includes('/private/cli/identity'))
      return new Response(JSON.stringify({ userId: 'user-1', email: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } })
  }
  let threw = false
  try {
    await resolveAccountIdentity('test-key')
  }
  catch (error) {
    threw = true
    ok(/email not found/.test(error.message))
  }
  finally {
    globalThis.fetch = originalFetch
  }
  ok(threw, 'a missing email must not produce a partial identity')
})
