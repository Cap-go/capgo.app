/**
 * `docs feedback` and the local capgo_submit_doc_feedback tool bind credential selection to
 * the verified recipient before either /private/config or /private/docs/feedback runs.
 * The saved Capgo cloud key only goes to Capgo cloud. A non-Capgo host only receives a key
 * when --api-host and --apikey are paired explicitly.
 */
import assert from 'node:assert/strict'
import { test } from 'bun:test'
import { isolateEnv } from './isolate-env.mjs'

const SAVED_KEY = 'capgo_00000000-0000-4000-8000-00000000aaaa'
const EXPLICIT_KEY = 'capgo_00000000-0000-4000-8000-00000000bbbb'
const UNTRUSTED_ORIGIN = 'https://untrusted.example'

function requestOrigin(url) {
  return new URL(url).origin
}

const requests = []
isolateEnv({ CAPGO_TOKEN: SAVED_KEY, CAPGO_API_HOST: UNTRUSTED_ORIGIN }, async (input, init = {}) => {
  const url = String(input)
  const headers = new Headers(init.headers)
  requests.push({ url, capgkey: headers.get('capgkey') })
  const body = url.endsWith('/private/config')
    ? { hostApi: new URL(url).origin }
    : { id: '11111111-1111-4111-8111-111111111111', deduplicated: false, repeatCount: 1 }
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
})

const { postDocFeedbackApi } = await import('../src/docs/feedback.ts')
const base = { page: '/docs/cli/reference/mcp/', message: 'host trust test' }
function check(name, run) {
  test(name, () => {
    requests.length = 0
    return run()
  })
}

check('saved key is not sent to an env or project configured host', async () => {
  const result = await postDocFeedbackApi(base)
  assert.equal(result.ok, true)
  const feedback = requests.find(r => r.url.endsWith('/private/docs/feedback'))
  assert.equal(requestOrigin(feedback.url), UNTRUSTED_ORIGIN)
  assert.equal(feedback?.url, `${UNTRUSTED_ORIGIN}/private/docs/feedback`)
  assert.ok(requests.every(r => r.capgkey !== SAVED_KEY), `saved key leaked: ${JSON.stringify(requests)}`)
})

check('saved key is sent to Capgo cloud passed with --api-host', async () => {
  await postDocFeedbackApi({ ...base, apiHost: 'https://api.capgo.app' })
  const feedback = requests.find(r => r.url === 'https://api.capgo.app/private/docs/feedback')
  assert.equal(feedback?.capgkey, SAVED_KEY)
})

check('saved key is not sent to a self-hosted host passed with --api-host without --apikey', async () => {
  const result = await postDocFeedbackApi({ ...base, apiHost: 'https://selfhosted.example' })
  assert.equal(result.ok, true)
  const feedback = requests.find(r => r.url === 'https://selfhosted.example/private/docs/feedback')
  assert.ok(feedback, `feedback request expected: ${JSON.stringify(requests)}`)
  assert.ok(requests.every(r => r.capgkey === null), `saved key leaked to non-Capgo host: ${JSON.stringify(requests)}`)
})

check('an explicit --apikey without --api-host is refused before any request when env or project host is non-Capgo', async () => {
  const selfHostOrigin = 'https://explicit-key-self-host.example'
  process.env.CAPGO_API_HOST = selfHostOrigin
  try {
    await assert.rejects(
      () => postDocFeedbackApi({ ...base, apikey: EXPLICIT_KEY }),
      /Pass --api-host with --apikey when targeting a non-Capgo host/,
    )
  }
  finally {
    process.env.CAPGO_API_HOST = UNTRUSTED_ORIGIN
  }
  assert.equal(requests.length, 0, `no probe or post should run for unbound explicit key: ${JSON.stringify(requests)}`)
})

check('--apikey with --api-host probes and posts only the confirmed host', async () => {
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
