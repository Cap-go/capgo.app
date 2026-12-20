import { afterEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/legacy_cli_manifest_warning/index.js'

const WARNINGS_URL = 'https://sb.capgo.app/rest/v1/rpc/get_organization_cli_warnings'
const MARKER = 'x-capgo-snippet'

function stubOrigin(response: Response | object) {
  const origin = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => response)
  vi.stubGlobal('fetch', origin)
  return origin
}

function warningsRequest(cliVersion: string) {
  return new Request(WARNINGS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'capgkey': 'key', 'apikey': 'sb_publishable_x', 'authorization': 'Bearer sb_publishable_x' },
    body: JSON.stringify({ orgid: 'org', cli_version: cliVersion }),
  })
}

describe('legacy_cli_manifest_warning snippet marker', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('marks forwarded responses and keeps status, headers and body', async () => {
    const origin = stubOrigin(new Response('bundle-body', {
      status: 201,
      statusText: 'Created',
      headers: { 'content-type': 'text/plain', 'x-origin': 'api' },
    }))

    const response = await snippet.fetch(new Request('https://sb.capgo.app/functions/v1/bundle', { method: 'POST', body: '{}' }))

    expect(origin).toHaveBeenCalledTimes(1)
    expect(response.status).toBe(201)
    expect(response.statusText).toBe('Created')
    expect(response.headers.get('x-origin')).toBe('api')
    expect(response.headers.get('content-type')).toBe('text/plain')
    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(await response.text()).toBe('bundle-body')
  })

  it('marks error responses from the Workers', async () => {
    stubOrigin(new Response('{"message":"no"}', { status: 401 }))

    const response = await snippet.fetch(new Request('https://sb.capgo.app/functions/v1/channel'))

    expect(response.status).toBe(401)
    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(await response.text()).toBe('{"message":"no"}')
  })

  it('still injects the legacy manifest warning for old CLIs, with the marker', async () => {
    stubOrigin(Response.json([{ code: 'other', message: 'Update CLI', fatal: false }]))

    const response = await snippet.fetch(warningsRequest('7.12.0'))
    const warnings = await response.json() as Array<{ code: string }>

    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(warnings.map(warning => warning.code)).toEqual(['other', 'legacy_manifest_upload'])
  })

  it('leaves warnings for current CLIs unchanged apart from the marker', async () => {
    stubOrigin(Response.json([{ code: 'other', message: 'Update CLI', fatal: false }]))

    const response = await snippet.fetch(warningsRequest('8.30.0'))
    const warnings = await response.json() as Array<{ code: string }>

    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(warnings.map(warning => warning.code)).toEqual(['other'])
  })

  it.each([
    ['PUT', '/functions/v1/bundle', 'https://api.capgo.app/bundle'],
    ['DELETE', '/functions/v1/bundle/ai_bump_level?x=1', 'https://api.capgo.app/bundle/ai_bump_level?x=1'],
    ['POST', '/functions/v1/channel', 'https://api.capgo.app/channel'],
    ['POST', '/functions/v1/bundles', 'https://api.capgo.app/bundles'],
    ['POST', '/functions/v1/private', 'https://api.capgo.app/private'],
    ['POST', '/functions/v1/privates/config', 'https://api.capgo.app/privates/config'],
    ['POST', '/functions/v1/private/set_manifest', 'https://api.capgo.app/private/set_manifest'],
    ['DELETE', '/functions/v1/private/delete_failed_version', 'https://api.capgo.app/private/delete_failed_version'],
    ['POST', '/functions/v1/private/stats?x=1', 'https://api.capgo.app/private/stats?x=1'],
    ['GET', '/functions/v1/triggers/health', 'https://api.capgo.app/triggers/health'],
    ['POST', '/functions/v1/triggers/on_organization_create', 'https://api.capgo.app/triggers/on_organization_create'],
    ['POST', '/functions/v1/updatesX', 'https://api.capgo.app/updatesX'],
    ['POST', '/functions/v1/filesX', 'https://api.capgo.app/filesX'],
    ['POST', '/functions/v1/updates', 'https://plugin.capgo.app/updates'],
    ['POST', '/functions/v1/updates/manifest_size', 'https://plugin.capgo.app/updates/manifest_size'],
    ['POST', '/functions/v1/stats', 'https://plugin.capgo.app/stats'],
    ['POST', '/functions/v1/stats/batch?v=2', 'https://plugin.capgo.app/stats/batch?v=2'],
    ['POST', '/functions/v1/channel_self', 'https://plugin.capgo.app/channel_self'],
    ['GET', '/functions/v1/channel_self/list', 'https://plugin.capgo.app/channel_self/list'],
    ['POST', '/functions/v1/updates_debug', 'https://plugin.capgo.app/updates'],
    ['POST', '/functions/v1/updates_debug/foo?x=1', 'https://plugin.capgo.app/updates/foo?x=1'],
    ['POST', '/functions/v1/files', 'https://files.capgo.app/files'],
    ['POST', '/functions/v1/files/upload_link', 'https://files.capgo.app/files/upload_link'],
    ['PATCH', '/functions/v1/files/upload/attachments/abc', 'https://files.capgo.app/files/upload/attachments/abc'],
    ['POST', '/functions/v1/private/files', 'https://files.capgo.app/private/files'],
    ['POST', '/functions/v1/private/files/upload/abc', 'https://files.capgo.app/private/files/upload/abc'],
    ['POST', '/functions/v1/private/download_link', 'https://files.capgo.app/private/download_link'],
    ['POST', '/functions/v1/private/download_link/extra?x=1', 'https://files.capgo.app/private/download_link/extra?x=1'],
  ])('forwards %s %s to the Cloudflare backend', async (method, path, target) => {
    const origin = stubOrigin(Response.json({ status: 'success' }, { status: 200 }))
    const request = new Request(`https://sb.capgo.app${path}`, {
      method,
      headers: { 'authorization': 'Bearer anon', 'capgkey': 'key', 'content-type': 'application/json' },
      ...(method === 'GET' ? {} : { body: '{"app_id":"com.test.app"}' }),
    })

    const response = await snippet.fetch(request)

    expect(origin).toHaveBeenCalledTimes(1)
    const forwarded = origin.mock.calls[0][0] as Request
    expect(forwarded.url).toBe(target)
    expect(forwarded.method).toBe(method)
    expect(forwarded.headers.get('authorization')).toBe('Bearer anon')
    expect(forwarded.headers.get('capgkey')).toBe('key')
    expect(await forwarded.text()).toBe(method === 'GET' ? '' : '{"app_id":"com.test.app"}')
    expect(response.status).toBe(200)
    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(await response.json()).toEqual({ status: 'success' })
  })

  it('preserves the legacy readiness body after checking the API Worker', async () => {
    const origin = stubOrigin(Response.json({ status: 'ok' }))
    const response = await snippet.fetch(new Request('https://sb.capgo.app/functions/v1/triggers/health?probe=1'))
    expect((origin.mock.calls[0][0] as Request).url).toBe('https://api.capgo.app/triggers/health?probe=1')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/plain')
    expect(await response.text()).toBe('OK')
  })

  it('passes through readiness failures', async () => {
    stubOrigin(new Response('unavailable', { status: 503 }))
    const response = await snippet.fetch(new Request('https://sb.capgo.app/functions/v1/triggers/health'))
    expect(response.status).toBe(503)
    expect(await response.text()).toBe('unavailable')
  })

  it('rejects old-CLI private/upload_link in the snippet without forwarding', async () => {
    const origin = stubOrigin(new Response('should not be called'))

    const response = await snippet.fetch(new Request('https://sb.capgo.app/functions/v1/private/upload_link', { method: 'POST', body: '{}' }))

    expect(origin).not.toHaveBeenCalled()
    expect(response.status).toBe(410)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(await response.json()).toMatchObject({ error: 'legacy_cli_unsupported' })
  })

  it.each([
    ['GET', 'https://sb.capgo.app/'],
    ['GET', 'https://sb.capgo.app/storage/v1/object/public/images/a.png'],
    ['POST', 'https://sb.capgo.app/storage/v1/object/images/a.png'],
    ['GET', 'https://sb.capgo.app/realtime/v1/websocket'],
    ['POST', 'https://sb.capgo.app/functions/v2/bundle'],
    ['GET', 'https://sb.capgo.app/graphql/v1'],
    ['GET', 'https://sb.capgo.app./storage/v1/object/public/images/a.png'],
    ['GET', 'https://sb.capgo.app/auth/v1'],
  ])('answers %s %s itself: nothing reaches the old Supabase origin', async (method, url) => {
    const origin = stubOrigin(new Response('origin'))

    const response = await snippet.fetch(new Request(url, { method, ...(method === 'GET' ? {} : { body: '{}' }) }))

    expect(origin).not.toHaveBeenCalled()
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get(MARKER)).toBe('legacy')
    expect(await response.json()).toMatchObject({ error: 'not_found', message: expect.stringContaining('npx @capgo/cli@latest') })
  })

  it('leaves other hosts untouched', async () => {
    const origin = stubOrigin(new Response('origin'))
    const request = new Request('https://other.capgo.app/functions/v1/bundle', { method: 'POST', body: '{}' })

    const response = await snippet.fetch(request)

    expect(origin).toHaveBeenCalledWith(request)
    expect(await response.text()).toBe('origin')
  })

  it('returns WebSocket upgrade responses untouched', async () => {
    const upgrade = { status: 101, headers: new Headers({ upgrade: 'websocket' }) }
    stubOrigin(upgrade)

    const response = await snippet.fetch(new Request('https://other.capgo.app/realtime/v1/websocket'))

    expect(response).toBe(upgrade)
    expect(upgrade.headers.get(MARKER)).toBeNull()
  })
})

describe('legacy_cli_manifest_warning snippet: auth relay to our GoTrue', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('relays an email link to the API auth relay with its query, keeping the redirect', async () => {
    const origin = stubOrigin(new Response(null, { status: 303, headers: { location: 'https://console.capgo.app/forgot_password?step=2#access_token=x' } }))

    const response = await snippet.fetch(new Request('https://sb.capgo.app/auth/v1/verify?token=abc&type=recovery&redirect_to=https%3A%2F%2Fconsole.capgo.app'))

    const [forwarded, init] = origin.mock.calls[0] as [Request, RequestInit]
    expect(forwarded.url).toBe('https://api.capgo.app/private/console/auth/verify?token=abc&type=recovery&redirect_to=https%3A%2F%2Fconsole.capgo.app')
    expect(forwarded.method).toBe('GET')
    expect(init).toEqual({ redirect: 'manual' })
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://console.capgo.app/forgot_password?step=2#access_token=x')
    expect(response.headers.get(MARKER)).toBe('legacy')
  })

  it('relays a SAML ACS POST with its form body', async () => {
    const origin = stubOrigin(new Response(null, { status: 302, headers: { location: 'https://console.capgo.app/sso-callback' } }))

    const response = await snippet.fetch(new Request('https://sb.capgo.app/auth/v1/sso/saml/acs', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'SAMLResponse=abc&RelayState=xyz',
    }))

    const [forwarded] = origin.mock.calls[0] as [Request, RequestInit]
    expect(forwarded.url).toBe('https://api.capgo.app/private/console/auth/sso/saml/acs')
    expect(forwarded.method).toBe('POST')
    expect(await forwarded.text()).toBe('SAMLResponse=abc&RelayState=xyz')
    expect(response.status).toBe(302)
  })

  it('relays a GitHub OAuth callback GET to the API auth relay, keeping the redirect', async () => {
    const origin = stubOrigin(new Response(null, { status: 302, headers: { location: 'https://console.capgo.app/login#access_token=gh-token' } }))

    const response = await snippet.fetch(new Request('https://sb.capgo.app/auth/v1/callback?code=gh-code&state=signed-state'))

    const [forwarded, init] = origin.mock.calls[0] as [Request, RequestInit]
    expect(forwarded.url).toBe('https://api.capgo.app/private/console/auth/callback?code=gh-code&state=signed-state')
    expect(forwarded.method).toBe('GET')
    expect(init).toEqual({ redirect: 'manual' })
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('https://console.capgo.app/login#access_token=gh-token')
    expect(response.headers.get(MARKER)).toBe('legacy')
  })

  it('relays auth on the fully qualified host too', async () => {
    const origin = stubOrigin(new Response('ok'))

    await snippet.fetch(new Request('https://sb.capgo.app./auth/v1/health'))

    expect((origin.mock.calls[0][0] as Request).url).toBe('https://api.capgo.app/private/console/auth/health')
  })

  it('leaves auth paths on other hosts alone', async () => {
    const origin = stubOrigin(new Response('ok'))
    const other = new Request('https://example.supabase.co/auth/v1/health')

    await snippet.fetch(other)

    expect(origin).toHaveBeenCalledWith(other)
  })
})
