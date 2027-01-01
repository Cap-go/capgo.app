#!/usr/bin/env bun
/**
 * Unit tests for the shared auth core (src/auth/session.ts) — the single
 * validate/persist/introspect path behind `capgo login` and the MCP
 * capgo_login / capgo_whoami / capgo_logout tools.
 *
 * Covers the deterministic, offline surface: input guards, env-source detection,
 * local-key removal, and the pure user-facing message builders (which encode the
 * exact login / whoami / logout wording the tool handlers return — including the
 * honest "you are still signed in via …" logout branches).
 *
 * The save path uses a synthetic identity and a stalled analytics request.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

console.log('🧪 Testing auth/session...\n')

let pass = 0
let fail = 0
async function test(name, fn) {
  try { console.log(`🔍 ${name}`); await fn(); console.log(`✅ ${name}\n`); pass++ }
  catch (e) { console.error(`❌ ${name}`); console.error(`   ${e.message}\n`); fail++ }
}
function ok(c, m) { if (!c) throw new Error(m || 'expected truthy') }
function eq(a, b, m) { if (a !== b) throw new Error(m || `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`) }

const {
  validateAndSaveKey,
  getLoginState,
  clearSavedKey,
  loginSuccessMessage,
  whoamiMessage,
  logoutMessage,
} = await import('../src/auth/session.ts')
const { resolveAccountIdentity } = await import('../src/user/whoami.ts')

await test('validateAndSaveKey rejects an empty key (no write, no network)', async () => {
  let threw = false
  try { await validateAndSaveKey('') }
  catch (e) { threw = true; ok(/Missing API key/.test(e.message), `unexpected message: ${e.message}`) }
  ok(threw, 'must throw on empty key')
})

await test('validateAndSaveKey(local) refuses outside a git repository', async () => {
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

await test('login saves before telemetry finishes and flush cancels the stalled request', async () => {
  const { flushAnalytics } = await import('../src/analytics/track.ts')
  const dir = mkdtempSync(join(tmpdir(), 'capgo-login-'))
  const prev = process.cwd()
  const originalFetch = globalThis.fetch
  const apiHost = 'https://login.example.com'
  const events = []
  const flags = ['CAPGO_DISABLE_TELEMETRY', 'CAPGO_DISABLE_POSTHOG']
  const values = flags.map(flag => process.env[flag])
  try {
    for (const flag of flags) delete process.env[flag]
    process.chdir(dir)
    writeFileSync('.git', '')
    globalThis.fetch = async (input, init) => {
      if (String(input) === `${apiHost}/private/config`)
        return Response.json({})
      if (String(input) === `${apiHost}/private/cli/identity`)
        return Response.json({ userId: 'test-user' })
      events.push({ url: String(input), ...init })
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }
    const result = await validateAndSaveKey('test-key', { local: true, apiHost })
    eq(result.userId, 'test-user')
    eq(readFileSync('.capgo', 'utf8'), 'test-key\n')
    if (process.platform !== 'win32') eq(statSync('.capgo').mode & 0o777, 0o600)
    eq(readFileSync('.gitignore', 'utf8').trim(), '.capgo')
    eq(events.length, 1)
    const [request] = events
    eq(request.url, `${apiHost}/private/events`)
    eq(request.headers.capgkey, 'test-key')
    const payload = JSON.parse(request.body)
    eq(payload.channel, 'user-login')
    eq(payload.event, 'User CLI login')
    eq(payload.tracking_version, 2)
    eq(request.signal.aborted, false)
    await flushAnalytics(0)
    eq(request.signal.aborted, true)
  }
  finally {
    globalThis.fetch = originalFetch
    flags.forEach((flag, i) => {
      if (values[i] === undefined) delete process.env[flag]
      else process.env[flag] = values[i]
    })
    process.chdir(prev)
    rmSync(dir, { recursive: true, force: true })
  }
})

await test('getLoginState detects the CAPGO_TOKEN env source without validating', async () => {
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

await test('clearSavedKey(local) removes ./.capgo and is idempotent', async () => {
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

await test('whoamiMessage covers signed-in / unverified / invalid / signed-out', () => {
  ok(/user u123/.test(whoamiMessage({ loggedIn: true, userId: 'u123', source: 'global', verified: true })), 'signed-in names the user')
  ok(/could not be reached/i.test(whoamiMessage({ loggedIn: true, source: 'env', verified: false })), 'unverified reported distinctly, not as logged-out')
  ok(/no longer valid/i.test(whoamiMessage({ loggedIn: false, source: 'local' })), 'present-but-invalid key is called out')
  ok(/not signed in\./i.test(whoamiMessage({ loggedIn: false })), 'no key → not signed in')
})

await test('logoutMessage is honest when a credential still remains', () => {
  const envRemains = logoutMessage(true, false, { loggedIn: true, source: 'env' })
  ok(/still signed in/i.test(envRemains) && /CAPGO_TOKEN/.test(envRemains), 'must warn the env token still authenticates')

  const localRemains = logoutMessage(true, false, { loggedIn: true, source: 'local' })
  ok(/still signed in/i.test(localRemains) && /scope "local"/.test(localRemains), 'must warn a cross-scope local key still authenticates')

  ok(/signed out/i.test(logoutMessage(true, false, { loggedIn: false })), 'clean sign-out when nothing remains')
  ok(/no .*to remove/i.test(logoutMessage(false, true, { loggedIn: false })), 'nothing-to-remove path')
})

await test('loginSuccessMessage names the user and the scope path', () => {
  const global = loginSuccessMessage('u9', false)
  ok(/user u9/.test(global) && global.includes('~/.capgo'), 'global path mentions user + ~/.capgo')
  ok(loginSuccessMessage('u9', true).includes('./.capgo'), 'local path mentions ./.capgo')
})

await test('account identity reads userId and email from private/cli/identity', async () => {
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

await test('account identity rejects missing email', async () => {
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

console.log(`📊 Results: ${pass} passed, ${fail} failed`)
if (fail > 0)
  process.exit(1)
