import { afterEach, describe, expect, it, vi } from 'vitest'
import { http_post_helper } from '../supabase/functions/_backend/triggers/queue_consumer.ts'

// The queue consumer runs inside the API worker, which also serves every
// trigger. Same-origin calls must go through the API_SELF service binding, not
// a public request back to our own hostname.
function context(apiSelf?: { fetch: ReturnType<typeof vi.fn> }) {
  return {
    env: { API_SECRET: 'testsecret', ...(apiSelf ? { API_SELF: apiSelf } : {}) },
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
  } as any
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('queue consumer self binding', () => {
  it('sends same-origin trigger calls through API_SELF', async () => {
    vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app')
    vi.stubEnv('API_SECRET', 'testsecret')
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const apiSelf = { fetch: vi.fn(async () => new Response('{"status":"ok"}')) }

    const response = await http_post_helper(context(apiSelf), 'cron_stat_app', 'cloudflare', { appId: 'com.example.app' }, 'cf-id', undefined, 'https://api.capgo.app/triggers/cron_stat_app?x=1')

    expect(response.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(apiSelf.fetch).toHaveBeenCalledOnce()
    const [url, init] = apiSelf.fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api-self.capgo.internal/triggers/cron_stat_app?x=1')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).apisecret).toBe('testsecret')
    expect(init.body).toBe(JSON.stringify({ appId: 'com.example.app' }))
  })

  it('uses plain fetch for another origin', async () => {
    vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app')
    vi.stubEnv('API_SECRET', 'testsecret')
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const apiSelf = { fetch: vi.fn(async () => new Response('{}')) }

    await http_post_helper(context(apiSelf), 'cron_stat_app', 'cloudflare_pp', {}, 'cf-id', undefined, 'https://pp.capgo.app/triggers/cron_stat_app')

    expect(apiSelf.fetch).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledOnce()
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://pp.capgo.app/triggers/cron_stat_app')
  })

  it('uses plain fetch when the worker has no API_SELF binding', async () => {
    vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app')
    vi.stubEnv('API_SECRET', 'testsecret')
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)

    await http_post_helper(context(), 'cron_stat_app', 'cloudflare', {}, 'cf-id', undefined, 'https://api.capgo.app/triggers/cron_stat_app')

    expect(fetchMock).toHaveBeenCalledOnce()
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://api.capgo.app/triggers/cron_stat_app')
  })

  it('targets the API worker by default and fails without CLOUDFLARE_FUNCTION_URL', async () => {
    vi.stubEnv('CLOUDFLARE_FUNCTION_URL', '')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))

    await expect(http_post_helper(context(), 'cron_stat_app', 'cloudflare', {}, 'cf-id')).rejects.toThrow()
  })
})
