#!/usr/bin/env bun
/**
 * `docs feedback` and the local capgo_submit_doc_feedback tool must not send the saved
 * API key to a host chosen by project config or env (`localApi`, CAPGO_API_HOST).
 * The saved key only goes to Capgo cloud or to a host passed explicitly with --api-host.
 */
import assert from 'node:assert/strict'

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

await check('an explicit --apikey is not sent to an env or project configured host', async () => {
  await postDocFeedbackApi({ ...base, apikey: EXPLICIT_KEY })
  assert.ok(requests.every(r => r.capgkey !== EXPLICIT_KEY), `explicit key leaked: ${JSON.stringify(requests)}`)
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

if (failed)
  process.exit(1)
