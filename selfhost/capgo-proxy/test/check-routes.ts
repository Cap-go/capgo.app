// Routing test for the capgo-proxy image, run by .github/workflows/selfhost_images.yml against the
// image with three stub-upstream.ts Workers (api, plugin, files) behind it, in plain-HTTP mode.
//   PROXY_URL=http://localhost:8080 EXPECT_PUBLIC_URL=http://localhost EXPECT_CAPTCHA_KEY=... \
//     bun selfhost/capgo-proxy/test/check-routes.ts

import { runInNewContext } from 'node:vm'

interface Echo {
  worker: string
  method: string
  path: string
  query: string
  cfConnectingIp: string | null
  forwardedFor: string | null
}

const proxyUrl = (process.env.PROXY_URL ?? 'http://localhost:8080').replace(/\/$/, '')
const expectedPublicUrl = process.env.EXPECT_PUBLIC_URL ?? 'http://localhost'
const expectedCaptchaKey = process.env.EXPECT_CAPTCHA_KEY ?? ''

const failures: string[] = []

function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`)
  if (!ok)
    failures.push(name)
}

async function echo(path: string, init: RequestInit = {}): Promise<{ response: Response, body: Echo | null }> {
  const response = await fetch(`${proxyUrl}${path}`, { redirect: 'manual', ...init })
  const body = response.headers.get('content-type')?.includes('application/json') ? await response.json() as Echo : null
  return { response, body }
}

// [request path, method, worker, path the worker must receive, query it must receive]
const ROUTES: Array<[string, string, string, string, string]> = [
  ['/api/app?limit=1', 'GET', 'api', '/app', '?limit=1'],
  ['/api', 'GET', 'api', '/', ''],
  ['/api/private/console/auth/token?grant_type=password', 'POST', 'api', '/private/console/auth/token', '?grant_type=password'],
  ['/plugin/updates', 'POST', 'plugin', '/plugin/updates', ''],
  ['/plugin/stats', 'POST', 'plugin', '/plugin/stats', ''],
  ['/plugin/channel_self', 'PUT', 'plugin', '/plugin/channel_self', ''],
  ['/serving_policy/com.example.app', 'GET', 'plugin', '/serving_policy/com.example.app', ''],
  ['/files/read/attachments/a/b.zip?key=1', 'GET', 'files', '/files/read/attachments/a/b.zip', '?key=1'],
  ['/files/upload/attachments/x', 'PATCH', 'files', '/files/upload/attachments/x', ''],
  ['/private/download_link', 'POST', 'files', '/private/download_link', ''],
  ['/private/upload_link', 'POST', 'files', '/private/upload_link', ''],
  ['/private/files/upload/attachments/x', 'POST', 'files', '/private/files/upload/attachments/x', ''],
  ['/auth/v1/token?grant_type=password', 'POST', 'api', '/private/console/auth/token', '?grant_type=password'],
  ['/auth/v1/verify?token=abc&type=signup&redirect_to=https%3A%2F%2Fx', 'GET', 'api', '/private/console/auth/verify', '?token=abc&type=signup&redirect_to=https%3A%2F%2Fx'],
  ['/auth/v1/sso/saml/acs', 'POST', 'api', '/private/console/auth/sso/saml/acs', ''],
  ['/functions/v1/triggers/cron_email', 'POST', 'api', '/triggers/cron_email', ''],
  ['/functions/v1/triggers/queue_consumer/sync', 'POST', 'api', '/triggers/queue_consumer/sync', ''],
  ['/functions/v1/private/config', 'GET', 'api', '/private/config', ''],
  ['/functions/v1/app?page=2', 'GET', 'api', '/app', '?page=2'],
  ['/functions/v1/ok', 'GET', 'api', '/ok', ''],
  ['/functions/v1/updatesX', 'GET', 'api', '/updatesX', ''],
  ['/functions/v1/updates?x=1', 'POST', 'plugin', '/updates', '?x=1'],
  ['/functions/v1/stats', 'POST', 'plugin', '/stats', ''],
  ['/functions/v1/channel_self', 'DELETE', 'plugin', '/channel_self', ''],
  ['/functions/v1/updates_debug', 'POST', 'plugin', '/updates', ''],
  ['/functions/v1/updates_debug/x?y=1', 'POST', 'plugin', '/updates/x', '?y=1'],
  ['/functions/v1/files/read/attachments/x', 'GET', 'files', '/files/read/attachments/x', ''],
  ['/functions/v1/private/upload_link', 'POST', 'files', '/private/upload_link', ''],
  ['/functions/v1/private/download_link', 'POST', 'files', '/private/download_link', ''],
  ['/functions/v1/private/files/upload/x', 'POST', 'files', '/private/files/upload/x', ''],
]

async function checkRoutes() {
  for (const [path, method, worker, expectedPath, expectedQuery] of ROUTES) {
    const { response, body } = await echo(path, { method, body: method === 'GET' ? undefined : '{}' })
    const got = body ? `${body.worker} ${body.method} ${body.path}${body.query}` : `HTTP ${response.status} ${response.headers.get('content-type')}`
    check(`${method} ${path} -> ${worker} ${expectedPath}${expectedQuery}`, body?.worker === worker && body.method === method && body.path === expectedPath && body.query === expectedQuery, got)
  }
}

async function checkClientIp() {
  const spoofed = '203.0.113.66'
  const { response, body } = await echo('/api/ok', { headers: { 'CF-Connecting-IP': spoofed, 'X-Forwarded-For': spoofed } })
  check('CF-Connecting-IP from the client is replaced', !!body?.cfConnectingIp && body.cfConnectingIp !== spoofed, String(body?.cfConnectingIp))
  check('CF-Connecting-IP is the client address Caddy saw', !!body && body.cfConnectingIp === body.forwardedFor, `${body?.cfConnectingIp} vs ${body?.forwardedFor}`)
  check('Worker responses get no console headers', !response.headers.has('content-security-policy'))
}

function checkWebSocket(): Promise<void> {
  const url = `${proxyUrl.replace(/^http/, 'ws')}/api/private/console/events?org_id=1`
  return new Promise((resolve) => {
    const socket = new WebSocket(url, ['capgo-console-events', 'bearer.test'])
    const timer = setTimeout(() => {
      check('WebSocket upgrade reaches the API worker', false, 'timed out')
      socket.close()
      resolve()
    }, 10_000)
    const finish = (ok: boolean, detail: string) => {
      clearTimeout(timer)
      check('WebSocket upgrade reaches the API worker', ok, detail)
      socket.close()
      resolve()
    }
    socket.onmessage = (event) => {
      const body = JSON.parse(String(event.data)) as Echo
      finish(body.worker === 'api' && body.path === '/private/console/events' && body.query === '?org_id=1', `${body.worker} ${body.path}${body.query}`)
    }
    socket.onerror = () => finish(false, 'socket error')
  })
}

async function checkConfigJs() {
  const response = await fetch(`${proxyUrl}/config.js`)
  const text = await response.text()
  check('/config.js is 200', response.status === 200, String(response.status))
  check('/config.js is JavaScript', /javascript/.test(response.headers.get('content-type') ?? ''), String(response.headers.get('content-type')))
  check('/config.js is not cached', response.headers.get('cache-control') === 'no-cache', String(response.headers.get('cache-control')))
  const fakeWindow: { __CAPGO_CONFIG__?: Record<string, string> } = {}
  try {
    runInNewContext(text, { window: fakeWindow })
  }
  catch (error) {
    check('/config.js runs', false, `${error}: ${text}`)
    return
  }
  const expected = {
    apiHost: `${expectedPublicUrl}/api`,
    appUrl: expectedPublicUrl,
    captchaKey: expectedCaptchaKey,
    servingPolicyUrl: `${expectedPublicUrl}/serving_policy/`,
  }
  check('/config.js renders the env values', JSON.stringify(fakeWindow.__CAPGO_CONFIG__) === JSON.stringify(expected), JSON.stringify(fakeWindow.__CAPGO_CONFIG__))
}

async function checkConsole() {
  const home = await fetch(`${proxyUrl}/`)
  const html = await home.text()
  check('/ serves the console', home.status === 200 && html.includes('/config.js'), String(home.status))
  const csp = home.headers.get('content-security-policy') ?? ''
  check('Console sends its CSP', csp.includes('default-src \'self\'') && csp.includes('frame-ancestors \'none\''), csp)
  check('CSP names no capgo.app host', !csp.includes('capgo.app'), csp)
  check('Plain HTTP: no upgrade-insecure-requests', !csp.includes('upgrade-insecure-requests'), csp)
  check('Console sends X-Frame-Options DENY', home.headers.get('x-frame-options') === 'DENY')
  check('index.html is revalidated', home.headers.get('cache-control') === 'no-cache', String(home.headers.get('cache-control')))

  const route = await fetch(`${proxyUrl}/app/com.example.app/bundles`)
  const routeHtml = await route.text()
  check('SPA fallback serves index.html', route.status === 200 && routeHtml === html, String(route.status))
  const privateRoute = await fetch(`${proxyUrl}/private/files_other`)
  check('/private/<other> is a console route, not the files worker', privateRoute.status === 200 && (await privateRoute.text()) === html, String(privateRoute.status))

  const asset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
  if (asset) {
    const assetResponse = await fetch(`${proxyUrl}${asset}`)
    await assetResponse.arrayBuffer()
    check('Built assets are cached for a year', assetResponse.status === 200 && (assetResponse.headers.get('cache-control') ?? '').includes('immutable'), `${assetResponse.status} ${assetResponse.headers.get('cache-control')}`)
  }
  else {
    check('index.html references a built asset', false)
  }
  const missing = await fetch(`${proxyUrl}/assets/missing-0000.js`)
  await missing.arrayBuffer()
  check('A missing asset is a 404, not index.html', missing.status === 404, String(missing.status))

  const version = await fetch(`${proxyUrl}/version.json`)
  await version.arrayBuffer()
  check('/version.json is not stored', version.status === 200 && version.headers.get('cache-control') === 'no-store', `${version.status} ${version.headers.get('cache-control')}`)

  const changePassword = await fetch(`${proxyUrl}/.well-known/change-password`, { redirect: 'manual' })
  check('/.well-known/change-password redirects', changePassword.status === 302 && changePassword.headers.get('location') === '/settings/account/change-password', `${changePassword.status} ${changePassword.headers.get('location')}`)
}

await checkRoutes()
await checkClientIp()
await checkWebSocket()
await checkConfigJs()
await checkConsole()

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nAll capgo-proxy routing checks passed')
