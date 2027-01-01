// Routing test for the capgo-proxy image, run by .github/workflows/selfhost_images.yml against the
// image with three stub-upstream.ts Workers (api, plugin, files) behind it, in plain-HTTP mode.
//   PROXY_URL=http://localhost:8080 EXPECT_PUBLIC_URL=http://localhost EXPECT_CAPTCHA_KEY=... \
//     bun selfhost/capgo-proxy/test/check-routes.ts

import { Buffer } from 'node:buffer'
import http from 'node:http'
import https from 'node:https'
import process from 'node:process'
import zlib from 'node:zlib'

interface Echo {
  worker: string
  method: string
  path: string
  query: string
  cfConnectingIp: string | null
  forwardedFor: string | null
  cfIpCountry: string | null
}

const proxyUrl = (process.env.PROXY_URL ?? 'http://localhost:8080').replace(/\/$/, '')
const expectedPublicUrl = process.env.EXPECT_PUBLIC_URL ?? 'http://localhost'
const expectedCaptchaKey = process.env.EXPECT_CAPTCHA_KEY ?? ''

const failures: string[] = []

function check(name: string, ok: boolean, detail = '') {
  // Details come from proxy responses: keep each report on one line.
  const shown = ok || !detail ? '' : ` (${detail.replace(/[\r\n]+/g, ' ')})`
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${shown}`)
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
  ['/api/translation/messages', 'GET', 'api', '/translation/messages', ''],
  // Under /api, the same split as the Workers' api.capgo.app routes.
  ['/api/files/download_link', 'POST', 'files', '/files/download_link', ''],
  ['/api/files/upload/attachments/x?uploadId=1', 'PUT', 'files', '/files/upload/attachments/x', '?uploadId=1'],
  ['/api/updates/manifest_size', 'POST', 'plugin', '/updates/manifest_size', ''],
  ['/api/updates?x=1', 'POST', 'plugin', '/updates', '?x=1'],
  ['/api/stats', 'POST', 'plugin', '/stats', ''],
  ['/api/channel_self', 'PUT', 'plugin', '/channel_self', ''],
  ['/api/plugin/ok', 'GET', 'plugin', '/plugin/ok', ''],
  ['/api/filesX', 'GET', 'api', '/filesX', ''],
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
  ['/functions/v1/triggers/http_dispatch/claim', 'POST', 'api', '/triggers/http_dispatch/claim', ''],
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
  const { response, body } = await echo('/api/ok', { headers: { 'CF-Connecting-IP': spoofed, 'X-Forwarded-For': spoofed, 'CF-IPCountry': 'US' } })
  check('CF-Connecting-IP from the client is replaced', !!body?.cfConnectingIp && body.cfConnectingIp !== spoofed, String(body?.cfConnectingIp))
  check('CF-Connecting-IP is the client address Caddy saw', !!body && body.cfConnectingIp === body.forwardedFor, `${body?.cfConnectingIp} vs ${body?.forwardedFor}`)
  check('CF-IPCountry from the client is removed', !!body && body.cfIpCountry === null, String(body?.cfIpCountry))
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
  try {
    // Parses without running it: an escaping bug in the template would be a syntax error here.
    new Bun.Transpiler({ loader: 'js' }).transformSync(text)
  }
  catch (error) {
    check('/config.js is valid JavaScript', false, String(error))
    return
  }
  const expected = {
    apiHost: `${expectedPublicUrl}/api`,
    appUrl: expectedPublicUrl,
    captchaKey: expectedCaptchaKey,
    servingPolicyUrl: `${expectedPublicUrl}/serving_policy/`,
  }
  const rendered = Object.fromEntries(Object.keys(expected).map(key => [key, readStringValue(text, key)]))
  check('/config.js renders the env values', JSON.stringify(rendered) === JSON.stringify(expected), JSON.stringify(rendered))
}

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' }

// Value of `key: '...'` in the rendered template, with the escapes Go's `js` template function writes.
function readStringValue(text: string, key: string): string | null {
  const literal = new RegExp(`\\b${key}: '((?:[^'\\\\]|\\\\.)*)'`).exec(text)?.[1]
  if (literal === undefined)
    return null
  return literal.replace(/\\(u[0-9a-f]{4}|x[0-9a-f]{2}|.)/gi, (_, escape: string) => {
    if (/^[ux]/i.test(escape) && escape.length > 1)
      return String.fromCharCode(Number.parseInt(escape.slice(1), 16))
    return ESCAPES[escape] ?? escape
  })
}

async function rawGet(path: string, headers: Record<string, string>): Promise<{ status: number, headers: http.IncomingHttpHeaders, body: Buffer }> {
  const url = new URL(`${proxyUrl}${path}`)
  const client = url.protocol === 'https:' ? https : http
  return await new Promise((resolve, reject) => {
    const req = client.request(url, { method: 'GET', headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | Uint8Array) => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

function headerValue(headers: http.IncomingHttpHeaders, name: string): string {
  const value = headers[name.toLowerCase()]
  return Array.isArray(value) ? value.join(', ') : (value ?? '')
}

async function checkPrecompressedAsset(assetPath: string, label: string, expectedContentType: RegExp) {
  const identity = await rawGet(assetPath, { 'Accept-Encoding': 'identity' })
  const identityContentType = headerValue(identity.headers, 'content-type')
  const identityCacheControl = headerValue(identity.headers, 'cache-control')
  const identityVary = headerValue(identity.headers, 'vary')
  check(
    `${label} (identity) is cached for a year and uncompressed`,
    identity.status === 200
    && identityCacheControl.includes('immutable')
    && !identity.headers['content-encoding']
    && expectedContentType.test(identityContentType)
    && headerValue(identity.headers, 'accept-ranges') === 'bytes'
    && /\baccept-encoding\b/i.test(identityVary)
    && identity.body.byteLength >= 1024,
    `${identity.status} ce=${headerValue(identity.headers, 'content-encoding')} ct=${identityContentType} cc=${identityCacheControl} vary=${identityVary} len=${identity.body.byteLength}`,
  )

  const zstd = await rawGet(assetPath, { 'Accept-Encoding': 'zstd' })
  const zstdDecompressed = zstd.headers['content-encoding'] === 'zstd' ? zlib.zstdDecompressSync(zstd.body) : null
  check(
    `${label} serves precompressed .zst sidecar`,
    zstd.status === 200
    && headerValue(zstd.headers, 'content-encoding') === 'zstd'
    && /\baccept-encoding\b/i.test(headerValue(zstd.headers, 'vary'))
    && headerValue(zstd.headers, 'content-type') === identityContentType
    && headerValue(zstd.headers, 'cache-control').includes('immutable')
    && headerValue(zstd.headers, 'accept-ranges') === 'bytes'
    && headerValue(zstd.headers, 'content-length') === String(zstd.body.byteLength)
    && zstd.body.byteLength < identity.body.byteLength
    && !!zstdDecompressed?.equals(identity.body),
    `${zstd.status} ce=${headerValue(zstd.headers, 'content-encoding')} ct=${headerValue(zstd.headers, 'content-type')} ar=${headerValue(zstd.headers, 'accept-ranges')} cl=${headerValue(zstd.headers, 'content-length')} raw=${zstd.body.byteLength}/${identity.body.byteLength}`,
  )

  const gzip = await rawGet(assetPath, { 'Accept-Encoding': 'gzip' })
  const gzipDecompressed = gzip.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(gzip.body) : null
  check(
    `${label} serves precompressed .gz sidecar`,
    gzip.status === 200
    && headerValue(gzip.headers, 'content-encoding') === 'gzip'
    && /\baccept-encoding\b/i.test(headerValue(gzip.headers, 'vary'))
    && headerValue(gzip.headers, 'content-type') === identityContentType
    && headerValue(gzip.headers, 'cache-control').includes('immutable')
    && headerValue(gzip.headers, 'accept-ranges') === 'bytes'
    && headerValue(gzip.headers, 'content-length') === String(gzip.body.byteLength)
    && gzip.body.byteLength < identity.body.byteLength
    && !!gzipDecompressed?.equals(identity.body),
    `${gzip.status} ce=${headerValue(gzip.headers, 'content-encoding')} ct=${headerValue(gzip.headers, 'content-type')} ar=${headerValue(gzip.headers, 'accept-ranges')} cl=${headerValue(gzip.headers, 'content-length')} raw=${gzip.body.byteLength}/${identity.body.byteLength}`,
  )

  const preferred = await rawGet(assetPath, { 'Accept-Encoding': 'zstd, gzip' })
  check(
    `${label} prefers precompressed zstd over gzip`,
    preferred.status === 200
    && headerValue(preferred.headers, 'content-encoding') === 'zstd'
    && headerValue(preferred.headers, 'accept-ranges') === 'bytes'
    && preferred.body.equals(zstd.body),
    `${preferred.status} ce=${headerValue(preferred.headers, 'content-encoding')} ar=${headerValue(preferred.headers, 'accept-ranges')}`,
  )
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

  const jsAsset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
  if (jsAsset)
    await checkPrecompressedAsset(jsAsset, 'Built JS asset', /javascript/)
  else
    check('index.html references a built asset', false)

  const cssAsset = /href="(\/assets\/[^"]+\.css)"/.exec(html)?.[1]
  if (cssAsset)
    await checkPrecompressedAsset(cssAsset, 'Built CSS asset', /text\/css/)
  const missing = await fetch(`${proxyUrl}/assets/missing-0000.js`)
  await missing.arrayBuffer()
  check('A missing asset is a 404, not index.html', missing.status === 404, String(missing.status))

  // The API worker reads the font from /invoice, the console from its API host.
  for (const path of ['/invoice', '/api/invoice']) {
    const font = await fetch(`${proxyUrl}${path}/NotoSansCJKsc-Regular-subset.otf`)
    const start = new TextDecoder().decode((await font.arrayBuffer()).slice(0, 4))
    check(`${path} serves the CJK invoice font`, font.status === 200 && start === 'OTTO', `${font.status} ${start}`)
  }

  const version = await fetch(`${proxyUrl}/version.json`)
  await version.arrayBuffer()
  check('/version.json is not stored', version.status === 200 && version.headers.get('cache-control') === 'no-store', `${version.status} ${version.headers.get('cache-control')}`)

  const wellKnownRedirect = await fetch(`${proxyUrl}/.well-known/change-password`, { redirect: 'manual' })
  check('/.well-known/change-password redirects', wellKnownRedirect.status === 302 && wellKnownRedirect.headers.get('location') === '/settings/account/change-password', `${wellKnownRedirect.status} ${wellKnownRedirect.headers.get('location')}`)
}

async function rawRequest(
  path: string,
  options: { method?: string, headers?: Record<string, string>, body?: string } = {},
): Promise<{ status: number, headers: http.IncomingHttpHeaders, body: Buffer }> {
  const url = new URL(path, proxyUrl)
  const method = options.method ?? 'GET'
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method,
      headers: options.headers,
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(Buffer.from(chunk)))
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: Buffer.concat(chunks),
      }))
    })
    req.on('error', reject)
    if (options.body)
      req.write(options.body)
    req.end()
  })
}

function varyTokens(vary: string | string[] | undefined): string[] {
  const raw = Array.isArray(vary) ? vary.join(',') : (vary ?? '')
  return raw.split(',').map(v => v.trim().toLowerCase()).filter(Boolean)
}

async function checkCompression() {
  // Every plugin and API route group compresses large JSON with zstd (preferred) and gzip.
  const compressedRoutes: Array<[string, string, string]> = [
    ['POST', '/api/updates?pad=2048', 'plugin'],
    ['GET', '/api/app?pad=2048', 'api'],
    ['POST', '/plugin/updates?pad=2048', 'plugin'],
    ['POST', '/auth/v1/token?pad=2048', 'api'],
    ['POST', '/functions/v1/updates?pad=2048', 'plugin'],
    ['POST', '/functions/v1/updates_debug?pad=2048', 'plugin'],
    ['GET', '/functions/v1/app?pad=2048', 'api'],
  ]

  for (const [method, path, expectedWorker] of compressedRoutes) {
    const body = method === 'GET' ? undefined : '{}'
    const zstdRes = await rawRequest(path, { method, body, headers: { 'Accept-Encoding': 'zstd, gzip' } })
    const zstdOk = zstdRes.status === 200 && zstdRes.headers['content-encoding'] === 'zstd'
    const zstdDecoded = zstdOk ? zlib.zstdDecompressSync(zstdRes.body) : Buffer.alloc(0)
    const zstdJson = zstdOk ? JSON.parse(zstdDecoded.toString('utf8')) as Echo : null
    const zstdVary = varyTokens(zstdRes.headers.vary)
    check(
      `${method} ${path} compresses with zstd and preserves Vary`,
      zstdOk
      && zstdRes.body.length < zstdDecoded.length
      && zstdJson?.worker === expectedWorker
      && zstdVary.includes('accept-encoding')
      && zstdVary.includes('origin'),
      `status=${zstdRes.status} ce=${zstdRes.headers['content-encoding']} wire=${zstdRes.body.length} raw=${zstdDecoded.length} vary=${zstdRes.headers.vary}`,
    )

    const gzipRes = await rawRequest(path, { method, body, headers: { 'Accept-Encoding': 'gzip' } })
    const gzipOk = gzipRes.status === 200 && gzipRes.headers['content-encoding'] === 'gzip'
    const gzipDecoded = gzipOk ? zlib.gunzipSync(gzipRes.body) : Buffer.alloc(0)
    const gzipJson = gzipOk ? JSON.parse(gzipDecoded.toString('utf8')) as Echo : null
    check(
      `${method} ${path} compresses with gzip when client only accepts gzip`,
      gzipOk && gzipRes.body.length < gzipDecoded.length && gzipJson?.worker === expectedWorker,
      `status=${gzipRes.status} ce=${gzipRes.headers['content-encoding']} wire=${gzipRes.body.length} raw=${gzipDecoded.length}`,
    )
  }

  // Client without Accept-Encoding gets uncompressed JSON + Vary: Accept-Encoding.
  const identityRes = await rawRequest('/api/updates?pad=2048', { method: 'POST', body: '{}' })
  const identityJson = identityRes.status === 200 ? JSON.parse(identityRes.body.toString('utf8')) as Echo : null
  check(
    'Client without Accept-Encoding receives uncompressed JSON with Vary: Accept-Encoding',
    identityRes.status === 200
    && !identityRes.headers['content-encoding']
    && identityJson?.worker === 'plugin'
    && varyTokens(identityRes.headers.vary).includes('accept-encoding'),
    `status=${identityRes.status} ce=${identityRes.headers['content-encoding']} vary=${identityRes.headers.vary}`,
  )

  // Small JSON (<512 B) stays uncompressed (Caddy default minimum_length).
  const smallRes = await rawRequest('/api/updates', { method: 'POST', body: '{}', headers: { 'Accept-Encoding': 'zstd, gzip' } })
  check(
    'Small JSON (<512 B) stays uncompressed',
    smallRes.status === 200 && !smallRes.headers['content-encoding'],
    `status=${smallRes.status} ce=${smallRes.headers['content-encoding']} len=${smallRes.body.length}`,
  )

  // Cache-Control: no-transform prevents compression on compressed routes.
  const noTransformRes = await rawRequest('/api/updates?mode=notransform', {
    method: 'POST',
    body: '{}',
    headers: { 'Accept-Encoding': 'zstd, gzip' },
  })
  check(
    'Cache-Control: no-transform skips compression',
    noTransformRes.status === 200
    && !noTransformRes.headers['content-encoding']
    && (noTransformRes.headers['cache-control'] ?? '').includes('no-transform'),
    `status=${noTransformRes.status} ce=${noTransformRes.headers['content-encoding']} cc=${noTransformRes.headers['cache-control']}`,
  )

  // Files routes NEVER compress (neither binary .zip nor JSON payloads).
  const filesRoutes: Array<[string, number]> = [
    ['/files/read/attachments/a/b.zip?mode=binary', 4096],
    ['/api/files/download_link?mode=binary', 4096],
    ['/functions/v1/files/read/attachments/x?mode=binary', 4096],
    ['/files/read/attachments/a/b.json?pad=2048', 0],
  ]
  for (const [path, expectedBinaryLen] of filesRoutes) {
    const res = await rawRequest(path, { headers: { 'Accept-Encoding': 'zstd, gzip' } })
    const isBinaryOk = expectedBinaryLen === 0
      || (res.body.length === expectedBinaryLen && res.body[0] === 0x50 && res.body[1] === 0x4B)
    check(
      `Files route ${path} stays uncompressed`,
      res.status === 200 && !res.headers['content-encoding'] && isBinaryOk,
      `status=${res.status} ce=${res.headers['content-encoding']} len=${res.body.length}`,
    )
  }

  // Binary responses from the API worker also stay uncompressed via the MIME match list.
  const apiBinRes = await rawRequest('/api/build/artifact?mode=binary', { headers: { 'Accept-Encoding': 'zstd, gzip' } })
  check(
    'Binary response from API worker stays uncompressed',
    apiBinRes.status === 200 && !apiBinRes.headers['content-encoding'] && apiBinRes.body.length === 4096 && apiBinRes.body[0] === 0x50 && apiBinRes.body[1] === 0x4B,
    `status=${apiBinRes.status} ce=${apiBinRes.headers['content-encoding']} len=${apiBinRes.body.length}`,
  )

  // SSE streams (text/event-stream) stay uncompressed and stream incrementally without buffering.
  const sseStart = performance.now()
  const sseUrl = new URL('/api/build/logs?mode=sse', proxyUrl)
  const sseResult = await new Promise<{ status: number, ce: string | undefined, chunkTimes: number[], body: string }>((resolve, reject) => {
    const req = http.request({
      hostname: sseUrl.hostname,
      port: sseUrl.port || (sseUrl.protocol === 'https:' ? 443 : 80),
      path: `${sseUrl.pathname}${sseUrl.search}`,
      method: 'GET',
      headers: { 'Accept-Encoding': 'zstd, gzip' },
    }, (res) => {
      const chunkTimes: number[] = []
      const chunks: Buffer[] = []
      res.on('data', (chunk) => {
        chunkTimes.push(performance.now() - sseStart)
        chunks.push(Buffer.from(chunk))
      })
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        ce: res.headers['content-encoding'],
        chunkTimes,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    req.end()
  })
  check(
    'SSE (text/event-stream) stays uncompressed and streams without buffering',
    sseResult.status === 200
    && !sseResult.ce
    && sseResult.chunkTimes.length >= 2
    && (sseResult.chunkTimes.at(-1)! - sseResult.chunkTimes[0]) >= 150
    && sseResult.body.includes('data: chunk-1')
    && sseResult.body.includes('data: chunk-2'),
    `status=${sseResult.status} ce=${sseResult.ce} chunks=${JSON.stringify(sseResult.chunkTimes.map(Math.round))}`,
  )
}

await checkRoutes()
await checkClientIp()
await checkCompression()
await checkWebSocket()
await checkConfigJs()
await checkConsole()

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\nAll capgo-proxy routing checks passed')
