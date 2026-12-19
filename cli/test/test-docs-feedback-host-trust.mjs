#!/usr/bin/env bun
/**
 * `docs feedback` and the local capgo_submit_doc_feedback tool must not send the saved
 * API key to a host chosen by project config or env (`localApi`, CAPGO_API_HOST).
 * The saved key only goes to Capgo cloud or to a host passed explicitly with --api-host.
 * An explicit --apikey is the caller's choice and goes to the resolved host.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SAVED_KEY = 'capgo_00000000-0000-4000-8000-00000000aaaa'
const EXPLICIT_KEY = 'capgo_00000000-0000-4000-8000-00000000bbbb'
process.env.CAPGO_TOKEN = SAVED_KEY
const UNTRUSTED_ORIGIN = 'https://untrusted.example'
process.env.CAPGO_API_HOST = UNTRUSTED_ORIGIN

function requestOrigin(url) {
  return new URL(url).origin
}

const requests = []
globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  const headers = new Headers(init.headers)
  requests.push({ url, capgkey: headers.get('capgkey') })
  const body = url.endsWith('/private/config')
    ? { hostApi: new URL(url).origin }
    : { id: '11111111-1111-4111-8111-111111111111', deduplicated: false, repeatCount: 1 }
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

const { postDocFeedbackApi } = await import('../src/docs/feedback.ts')
const base = { page: '/docs/cli/reference/mcp/', message: 'host trust test' }

let failed = 0
async function check(name, run) {
  requests.length = 0
  try {
    await run()
    console.log(`✅ ${name}`)
  }
  catch (error) {
    failed++
    console.error(`❌ ${name}\n   ${error.message}`)
  }
}

await check('saved key is not sent to an env or project configured host', async () => {
  const result = await postDocFeedbackApi(base)
  assert.equal(result.ok, true)
  const feedback = requests.find(r => r.url.endsWith('/private/docs/feedback'))
  assert.equal(requestOrigin(feedback.url), UNTRUSTED_ORIGIN)
  assert.equal(feedback?.url, `${UNTRUSTED_ORIGIN}/private/docs/feedback`)
  assert.ok(requests.every(r => r.capgkey !== SAVED_KEY), `saved key leaked: ${JSON.stringify(requests)}`)
})

await check('saved key is sent to Capgo cloud passed with --api-host', async () => {
  await postDocFeedbackApi({ ...base, apiHost: 'https://api.capgo.app' })
  const feedback = requests.find(r => r.url === 'https://api.capgo.app/private/docs/feedback')
  assert.equal(feedback?.capgkey, SAVED_KEY)
})

await check('saved key is sent to a self-hosted host passed explicitly with --api-host', async () => {
  await postDocFeedbackApi({ ...base, apiHost: 'https://selfhosted.example' })
  const feedback = requests.find(r => r.url === 'https://selfhosted.example/private/docs/feedback')
  assert.equal(feedback?.capgkey, SAVED_KEY)
})

await check('an explicit --apikey is sent to the env or project configured host, the saved key is not', async () => {
  // A host no earlier case used, so the remote config is not cached and the probe really runs.
  const selfHostOrigin = 'https://explicit-key-self-host.example'
  process.env.CAPGO_API_HOST = selfHostOrigin
  try {
    await postDocFeedbackApi({ ...base, apikey: EXPLICIT_KEY })
  }
  finally {
    process.env.CAPGO_API_HOST = UNTRUSTED_ORIGIN
  }
  const config = requests.find(r => r.url.endsWith('/private/config'))
  assert.ok(config, `config probe expected: ${JSON.stringify(requests)}`)
  assert.equal(config.url, `${selfHostOrigin}/private/config`)
  assert.equal(config.capgkey, EXPLICIT_KEY)
  const feedback = requests.find(r => r.url.endsWith('/private/docs/feedback'))
  assert.equal(feedback?.url, `${selfHostOrigin}/private/docs/feedback`)
  assert.equal(feedback?.capgkey, EXPLICIT_KEY)
  assert.ok(requests.every(r => r.capgkey !== SAVED_KEY), `saved key leaked: ${JSON.stringify(requests)}`)
})

await check('an already cancelled call starts no config lookup and leaves no unhandled rejection', async () => {
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    const controller = new AbortController()
    controller.abort()
    const result = await postDocFeedbackApi({ ...base, apiHost: 'bad-url' }, controller.signal)
    assert.equal(result.data?.error, 'cancelled')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(requests.length, 0)
    assert.equal(unhandled.length, 0, `unhandled rejection: ${unhandled.map(String).join(', ')}`)
  }
  finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

await check('versions the API would reject are refused before any request', async () => {
  for (const extra of [{ sdkVersion: '' }, { sdkVersion: '   ' }, { cliVersion: 'not a version' }, { message: 'nul \u0000 inside' }]) {
    const result = await postDocFeedbackApi({ ...base, ...extra })
    assert.equal(result.ok, false, JSON.stringify(extra))
    assert.equal(result.data?.error, 'invalid_input', JSON.stringify(extra))
  }
  assert.equal(requests.length, 0)
  const ok = await postDocFeedbackApi({ ...base, apiHost: 'https://api.capgo.app', sdkVersion: '7.0.0-beta.1+build.5' })
  assert.equal(ok.ok, true)
})

await check('--apikey with --api-host probes and posts only the confirmed host', async () => {
  const confirmedHost = 'https://confirmed.example'
  await postDocFeedbackApi({ ...base, apikey: EXPLICIT_KEY, apiHost: confirmedHost })
  const config = requests.find(r => r.url.endsWith('/private/config'))
  assert.equal(config?.url, `${confirmedHost}/private/config`)
  assert.equal(config?.capgkey, EXPLICIT_KEY)
  assert.ok(requests.every(r => requestOrigin(r.url) !== UNTRUSTED_ORIGIN), 'must not probe untrusted localApi')
  const feedback = requests.find(r => r.url.endsWith('/private/docs/feedback'))
  assert.equal(feedback?.url, `${confirmedHost}/private/docs/feedback`)
  assert.equal(feedback?.capgkey, EXPLICIT_KEY)
})

await check('invalid input is rejected before any request', async () => {
  const result = await postDocFeedbackApi({ ...base, kind: 'nope' })
  assert.equal(result.ok, false)
  assert.equal(result.data?.error, 'invalid_input')
  assert.equal(requests.length, 0)
})

await check('a failed config probe stops the submission and sends no feedback', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input) => {
    requests.push({ url: String(input), capgkey: null })
    return new Response('unavailable', { status: 503 })
  }
  try {
    await assert.rejects(() => postDocFeedbackApi({ ...base, apiHost: 'https://probe-down.example' }), /Could not verify minimum Capgo CLI version/)
    assert.ok(requests.every(r => r.url.endsWith('/private/config')), `feedback sent after a failed probe: ${JSON.stringify(requests)}`)
    assert.ok(requests.length > 0)
  }
  finally {
    globalThis.fetch = realFetch
  }
})

await check('a stalled response body is released when the caller cancels', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input)
    if (url.endsWith('/private/config'))
      return realFetch(input, init)
    // Headers arrive, then the body never finishes until the signal aborts it.
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"id":'))
        init.signal?.addEventListener('abort', () => controller.error(init.signal.reason))
      },
    })
    return new Response(stream, { status: 200 })
  }
  try {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    const started = Date.now()
    const result = await postDocFeedbackApi({ ...base, apiHost: 'https://stalled.example' }, controller.signal)
    assert.equal(result.ok, false)
    assert.equal(result.data?.error, 'cancelled')
    assert.ok(Date.now() - started < 5000, 'returned promptly after cancellation')
  }
  finally {
    globalThis.fetch = realFetch
  }
})

await check('a cancel signal works without AbortSignal.any (Node 20.0 to 20.2)', async () => {
  const realAny = AbortSignal.any
  AbortSignal.any = undefined
  try {
    const result = await postDocFeedbackApi({ ...base, apiHost: 'https://api.capgo.app' }, new AbortController().signal)
    assert.equal(result.ok, true)
    const controller = new AbortController()
    controller.abort()
    const cancelled = await postDocFeedbackApi({ ...base, apiHost: 'https://api.capgo.app' }, controller.signal)
    assert.equal(cancelled.data?.error, 'cancelled')
  }
  finally {
    AbortSignal.any = realAny
  }
})

await check('an HTTP 200 without a feedback id is a failure', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).endsWith('/private/config'))
      return realFetch(input, init)
    return new Response('<html>proxy login</html>', { status: 200, headers: { 'content-type': 'text/html' } })
  }
  try {
    const result = await postDocFeedbackApi({ ...base, apiHost: 'https://proxy.example' })
    assert.equal(result.ok, false)
    assert.equal(result.data?.error, 'invalid_response')
    globalThis.fetch = async (input, init = {}) => String(input).endsWith('/private/config')
      ? realFetch(input, init)
      : new Response(JSON.stringify({ id: '' }), { status: 200 })
    const empty = await postDocFeedbackApi({ ...base, apiHost: 'https://proxy.example' })
    assert.equal(empty.ok, false)
    assert.equal(empty.data?.error, 'invalid_response')
  }
  finally {
    globalThis.fetch = realFetch
  }
})

await check('a local capacitor config that never settles is released by cancellation and sends nothing', async () => {
  const project = mkdtempSync(join(tmpdir(), 'capgo-doc-feedback-stalled-'))
  const previousCwd = process.cwd()
  const previousHost = process.env.CAPGO_API_HOST
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'stalled-config', private: true }))
  writeFileSync(join(project, 'capacitor.config.js'), 'module.exports = () => new Promise(() => {})\n')
  delete process.env.CAPGO_API_HOST
  process.chdir(project)
  try {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    const started = Date.now()
    let guard
    const result = await Promise.race([
      postDocFeedbackApi(base, controller.signal),
      new Promise((_, reject) => {
        guard = setTimeout(() => reject(new Error('feedback stayed pending on a stalled local config')), 3000)
      }),
    ]).finally(() => clearTimeout(guard))
    assert.equal(result.ok, false)
    assert.equal(result.data?.error, 'cancelled')
    assert.ok(Date.now() - started < 3000, 'returned promptly after cancellation')
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(requests.length, 0, `no request after cancellation: ${JSON.stringify(requests)}`)
  }
  finally {
    process.chdir(previousCwd)
    process.env.CAPGO_API_HOST = previousHost
    rmSync(project, { recursive: true, force: true })
  }
})

await check('the deadline keeps the CLI process alive and reports a timeout on a stalled local config', async () => {
  const project = mkdtempSync(join(tmpdir(), 'capgo-doc-feedback-deadline-'))
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'stalled-config-deadline', private: true }))
  writeFileSync(join(project, 'capacitor.config.js'), 'module.exports = () => new Promise(() => {})\n')
  // Run under Node, which the published CLI uses: AbortSignal.timeout alone does not keep a Node
  // process alive, so without a referenced deadline timer the child exits with no result.
  const bundle = join(project, 'feedback.mjs')
  const build = spawnSync(process.execPath, ['build', join(dirname(fileURLToPath(import.meta.url)), '../src/docs/feedback.ts'), '--target', 'node', '--format', 'esm', '--outfile', bundle], { encoding: 'utf8' })
  assert.equal(build.status, 0, build.stderr)
  const script = `const { postDocFeedbackApi } = await import(${JSON.stringify(pathToFileURL(bundle).href)})
const result = await postDocFeedbackApi({ page: '/docs/cli', message: 'deadline test' }, undefined, 300)
console.log(JSON.stringify(result.data))
process.exitCode = result.ok ? 0 : 1`
  try {
    const env = { ...process.env, CAPGO_DISABLE_TELEMETRY: '1' }
    delete env.CAPGO_API_HOST
    const child = spawnSync('node', ['--input-type=module', '-e', script], { cwd: project, env, encoding: 'utf8', timeout: 20000 })
    assert.equal(child.status, 1, `exit ${child.status}, stdout: ${child.stdout}, stderr: ${child.stderr}`)
    assert.match(child.stdout, /"error":"timeout"/)
  }
  finally {
    rmSync(project, { recursive: true, force: true })
  }
})

if (failed)
  process.exit(1)
