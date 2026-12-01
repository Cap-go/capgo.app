import { describe, expect, it, vi } from 'vitest'
import router from '../scripts/local-cloudflare-router.ts'
import { LOCAL_URL_HEADER, LOCAL_WORKER_HEADER } from '../scripts/local-cloudflare-proxy-headers.ts'
import { mapLegacyFunctionsPath } from '../supabase/functions/_backend/utils/functions_v1_compat.ts'

describe('mapLegacyFunctionsPath', () => {
  it.each([
    ['/functions/v1/updates', { worker: 'plugin', path: '/updates' }],
    ['/functions/v1/stats', { worker: 'plugin', path: '/stats' }],
    ['/functions/v1/channel_self', { worker: 'plugin', path: '/channel_self' }],
    ['/functions/v1/updates_debug', { worker: 'plugin', path: '/updates' }],
    ['/functions/v1/files/upload/attachments/abc', { worker: 'files', path: '/files/upload/attachments/abc' }],
    ['/functions/v1/files', { worker: 'files', path: '/files' }],
    ['/functions/v1/private/upload_link', { worker: 'files', path: '/private/upload_link' }],
    ['/functions/v1/private/download_link', { worker: 'files', path: '/private/download_link' }],
    ['/functions/v1/private/files/x', { worker: 'files', path: '/private/files/x' }],
    ['/functions/v1/private/upload_linked', { worker: 'api', path: '/private/upload_linked' }],
    ['/functions/v1/private/config', { worker: 'api', path: '/private/config' }],
    ['/functions/v1/triggers/queue_consumer/sync', { worker: 'api', path: '/triggers/queue_consumer/sync' }],
    ['/functions/v1/bundle', { worker: 'api', path: '/bundle' }],
    ['/functions/v1/updates_history', { worker: 'api', path: '/updates_history' }],
  ] as const)('maps %s', (pathname, expected) => {
    expect(mapLegacyFunctionsPath(pathname)).toEqual(expected)
  })

  it.each(['/updates', '/functions/v1/', '/functions/v2/updates', '/functionsv1/updates', '/storage/v1/object/x'])('ignores %s', (pathname) => {
    expect(mapLegacyFunctionsPath(pathname)).toBeNull()
  })
})

function bindings() {
  const call = () => vi.fn(async (request: Request) => new Response(request.url))
  return { API: { fetch: call() }, PLUGIN: { fetch: call() }, FILES: { fetch: call() } }
}

describe('local Cloudflare router', () => {
  it.each([
    ['/functions/v1/updates', 'PLUGIN', 'http://127.0.0.1:8787/updates'],
    ['/functions/v1/files/x', 'FILES', 'http://127.0.0.1:8787/files/x'],
    ['/functions/v1/private/upload_link', 'FILES', 'http://127.0.0.1:8787/private/upload_link'],
    ['/functions/v1/triggers/queue_consumer/sync?q=1', 'API', 'http://127.0.0.1:8787/triggers/queue_consumer/sync?q=1'],
  ] as const)('sends legacy %s to %s', async (path, binding, url) => {
    const env = bindings()
    await router.fetch(new Request(`http://127.0.0.1:8787${path}`, { method: 'POST', body: '{}' }), env)

    expect(env[binding].fetch).toHaveBeenCalledOnce()
    const forwarded = env[binding].fetch.mock.calls[0][0] as Request
    expect(forwarded.url).toBe(url)
    expect(forwarded.method).toBe('POST')
    expect(await forwarded.text()).toBe('{}')
  })

  it('keeps header-based routing for other paths', async () => {
    const env = bindings()
    const request = new Request('http://127.0.0.1:8787/updates', {
      method: 'POST',
      body: '{}',
      headers: { [LOCAL_WORKER_HEADER]: 'plugin', [LOCAL_URL_HEADER]: 'http://127.0.0.1:8788/updates?x=1' },
    })
    await router.fetch(request, env)

    expect(env.PLUGIN.fetch).toHaveBeenCalledOnce()
    const forwarded = env.PLUGIN.fetch.mock.calls[0][0] as Request
    expect(forwarded.url).toBe('http://127.0.0.1:8788/updates?x=1')
    expect(forwarded.headers.has(LOCAL_WORKER_HEADER)).toBe(false)
    expect(forwarded.headers.has(LOCAL_URL_HEADER)).toBe(false)
  })

  it('sends /files paths to the files worker from any port, like prod routes', async () => {
    const env = bindings()
    await router.fetch(new Request('http://127.0.0.1:8787/files/read/attachments/a.zip?key=1', {
      headers: { [LOCAL_WORKER_HEADER]: 'plugin', [LOCAL_URL_HEADER]: 'http://127.0.0.1:8788/files/read/attachments/a.zip?key=1' },
    }), env)

    expect(env.FILES.fetch).toHaveBeenCalledOnce()
    expect((env.FILES.fetch.mock.calls[0][0] as Request).url).toBe('http://127.0.0.1:8788/files/read/attachments/a.zip?key=1')
    expect(env.PLUGIN.fetch).not.toHaveBeenCalled()
  })

  it('defaults to the API worker', async () => {
    const env = bindings()
    await router.fetch(new Request('http://127.0.0.1:8787/private/config'), env)

    expect(env.API.fetch).toHaveBeenCalledOnce()
    expect(env.PLUGIN.fetch).not.toHaveBeenCalled()
  })
})
