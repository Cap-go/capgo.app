import type { MiddlewareKeyVariables } from '../backend/functions/_backend/utils/hono.ts'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { changelogDigest, changelogPlugins, getReleases } from '../backend/functions/_backend/private/changelog.ts'
import { withCacheDeadline } from '../backend/functions/_backend/utils/cache.ts'
import { cachedChangelog } from '../backend/functions/_backend/utils/changelog_cache.ts'
import { dependencySource, getDependency } from '../backend/functions/_backend/utils/changelog_dependencies.ts'
import { fetchAnonymousGithub } from '../backend/functions/_backend/utils/changelog_github.ts'

const edge = new Map<string, { response: Response, expires: number }>()
const shared = new Map<string, { value: string, expires: number }>()
const kv = {
  delete: vi.fn(async (key: string) => {
    shared.delete(key)
  }),
  get: vi.fn(async (key: string) => {
    const hit = shared.get(key)
    return hit && hit.expires > Date.now() ? JSON.parse(hit.value) : null
  }),
  put: vi.fn(async (key: string, value: string, options: { expirationTtl: number }) => {
    shared.set(key, { value, expires: Date.now() + options.expirationTtl * 1000 })
  }),
}
const ai = { run: vi.fn() }
const fetchMock = vi.fn()
let defaultUserId: string
let notes: string
let lastError: unknown

const app = new Hono<MiddlewareKeyVariables>()
app.onError((err, c) => {
  lastError = err
  if (err instanceof HTTPException)
    return err.getResponse()
  return c.text('Internal Server Error', 500)
})
app.use('*', async (c, next) => {
  c.set('auth', { userId: c.req.header('X-Test-User') ?? defaultUserId, authType: 'jwt', apikey: null, jwt: null })
  c.set('requestId', 'changelog-test')
  await next()
})
app.post('/digest', async c => c.json(await changelogDigest(c, await c.req.json())))
app.get('/parallel-plugins', async (c) => {
  const responses = await Promise.all([changelogPlugins(c), changelogPlugins(c)])
  return c.json(responses.map(response => response.status))
})
app.post('/parallel-digest', async (c) => {
  const body = { product: 'capacitor', fromVersion: '8.0.0', toVersion: '8.1.0' }
  return c.json(await Promise.all([changelogDigest(c, body), changelogDigest(c, body), changelogDigest(c, body)]))
})
app.get('/plugins', changelogPlugins)
app.get('/dependency', async c => c.json(await getDependency(c, c.req.query('name'))))
app.get('/releases', async c => c.json(await getReleases(c, { owner: 'ionic-team', repo: 'capacitor', tagPrefix: '' })))
app.get('/console-releases', async c => c.json(await getReleases(c, { repo: 'capgo.app', tagPrefix: 'capgo-' })))
app.get('/public-github', c => fetchAnonymousGithub(c, 'https://api.github.com/repos/example/plugin/releases', { 'User-Agent': 'capgo-app' }))
app.get('/plugin-releases', async (c) => {
  const dependency = await getDependency(c, '@capacitor/camera')
  if (!dependency.source)
    throw new Error('Missing test repository')
  return c.json(await getReleases(c, dependency.source))
})

function digest(body: Record<string, unknown> = {}, env: Record<string, unknown> = {}, user?: string) {
  return app.request('https://api.example.com/digest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...user ? { 'X-Test-User': user } : {} },
    body: JSON.stringify({ product: 'capacitor', fromVersion: '8.0.0', toVersion: '8.1.0', ...body }),
  }, { AI: ai, CHANNEL_SELF_STORE: kv, ...env })
}

beforeEach(() => {
  defaultUserId = crypto.randomUUID()
  edge.clear()
  shared.clear()
  vi.clearAllMocks()
  lastError = undefined
  notes = '### Bug Fixes\n* **android:** fix startup crash'
  vi.stubGlobal('caches', {
    open: async () => ({
      match: async (key: Request) => {
        const hit = edge.get(key.url)
        return hit && hit.expires > Date.now() ? hit.response.clone() : undefined
      },
      delete: async (key: Request) => edge.delete(key.url),
      put: async (key: Request, response: Response) => {
        const ttl = Number(/s-maxage=(\d+)/.exec(response.headers.get('Cache-Control') ?? '')?.[1])
        edge.set(key.url, { response: response.clone(), expires: Date.now() + ttl * 1000 })
      },
    }),
  })
  fetchMock.mockImplementation(async (url: string) => {
    if (url.startsWith('https://registry.npmjs.org/'))
      return Response.json({ name: '@capacitor/camera', version: '8.1.0', repository: { url: 'git+https://github.com/ionic-team/capacitor-camera.git' } })
    return Response.json([{ tag_name: '8.1.0', body: notes, html_url: 'https://github.com/ionic-team/capacitor/releases/tag/8.1.0' }])
  })
  vi.stubGlobal('fetch', fetchMock)
  ai.run.mockResolvedValue({ response: { headline: 'Android startup fixes.', highlights: [{ title: 'Startup crash', detail: 'Fixed on Android.', version: '8.1.0', type: 'fixed', impact: 'medium', relevant: false }], actionRequired: [] } })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('plugin catalog', () => {
  const request = () => app.request('https://api.example.com/plugins', {}, { CHANNEL_SELF_STORE: kv })
  const entry = { package: { name: '@capgo/example', links: { repository: 'https://github.com/Cap-go/capacitor-example' } } }

  const page = (from: number) => Array.from({ length: 250 }, (_, i) => ({ package: { name: `other-${from + i}` } }))
  const firstPage = [entry, ...page(0).slice(1)]

  it('runs one npm search for concurrent catalog misses', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    fetchMock.mockImplementation(async () => {
      started.resolve()
      await release.promise
      return Response.json({ total: 1, objects: [entry] })
    })
    const requests = Array.from({ length: 5 }, request)
    await started.promise
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(5))
    release.resolve()
    expect((await Promise.all(requests)).map(r => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('fails closed for waiting catalog callers and permits a later retry', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return new Response(null, { status: 429 })
    }).mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    const first = request()
    await started.promise
    const second = digest({ product: 'plugin', repo: 'capacitor-example' })
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(2))
    release.resolve()
    expect((await first).status).toBe(502)
    expect((await second).status).toBe(502)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect((await request()).status).toBe(200)
  })

  it('reuses a catalog completed during a slow KV miss when both writes fail', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return Response.json({ total: 1, objects: [entry] })
    }).mockImplementation(async () => new Response(null, { status: 429 }))
    const publisher = request()
    await started.promise
    kv.get.mockImplementationOnce(async () => {
      reading.resolve()
      await resume.promise
      return null
    })
    const follower = request()
    await reading.promise
    kv.put.mockRejectedValueOnce(new Error('KV unavailable'))
    vi.spyOn(edge, 'set').mockImplementation(() => { throw new Error('edge unavailable') })
    release.resolve()
    const published = await publisher
    resume.resolve()
    const result = await follower
    expect(published.status).toBe(200)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual(await published.json())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(kv.put).toHaveBeenCalledOnce()
  })

  it('keeps a catalog captured during publication past the join deadline', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const writing = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    kv.put.mockImplementationOnce(async () => {
      writing.resolve()
      await finish.promise
      throw new Error('KV unavailable')
    })
    vi.spyOn(edge, 'set').mockImplementation(() => { throw new Error('edge unavailable') })
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
      .mockImplementation(async () => new Response(null, { status: 429 }))
    const first = request()
    await writing.promise
    kv.get.mockImplementationOnce(async () => {
      reading.resolve()
      await resume.promise
      return null
    })
    const second = request()
    await reading.promise
    finish.resolve()
    expect((await first).status).toBe(200)
    vi.setSystemTime(Date.now() + 2001)
    resume.resolve()
    expect(await (await second).text()).toContain('capacitor-example')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('reuses the completed catalog during a blocked KV publication without starting a competing write', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    kv.put.mockImplementationOnce(async (key, value, options) => {
      started.resolve()
      await release.promise
      shared.set(key, { value, expires: Date.now() + options.expirationTtl * 1000 })
    })
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
      .mockResolvedValue(Response.json({ total: 1, objects: [{ package: { name: '@capgo/newer', links: { repository: 'https://github.com/Cap-go/capacitor-newer' } } }] }))
    const first = request()
    try {
      await withCacheDeadline(started.promise, 1000)
      const second = await withCacheDeadline(Promise.resolve(request()), 500)
      expect(await second.text()).toContain('capacitor-example')
    }
    finally {
      release.resolve()
      await first
    }
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(kv.put).toHaveBeenCalledOnce()
    edge.clear()
    expect(await (await request()).text()).toContain('capacitor-example')
  })

  it.each([-1000, 1000])('orders a delayed KV catalog by expiry after a local publication (%i ms)', async (offset) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    kv.get.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return {
        __changelogCacheV: 1,
        freshUntil: Date.now() + 6 * 3600000 + offset,
        value: [{ name: '@capgo/remote', repo: 'capacitor-remote', description: '', version: '', date: '' }],
      }
    })
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    const delayed = request()
    try {
      await withCacheDeadline(started.promise, 1000)
      expect(await (await request()).text()).toContain('capacitor-example')
    }
    finally {
      release.resolve()
    }
    expect(await (await delayed).text()).toContain(offset > 0 ? 'capacitor-remote' : 'capacitor-example')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('republishes the catalog after an abandoned write without rolling back either cache', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    kv.put.mockImplementationOnce(async (key, value, options) => {
      started.resolve()
      await release.promise
      shared.set(key, { value, expires: Date.now() + options.expirationTtl * 1000 })
    })
    const newer = { package: { name: '@capgo/newer', links: { repository: 'https://github.com/Cap-go/capacitor-newer' } } }
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
      .mockResolvedValueOnce(Response.json({ total: 1, objects: [newer] }))
    const first = request()
    try {
      await withCacheDeadline(started.promise, 1000)
      vi.setSystemTime(Date.now() + 2001)
      expect(await (await request()).text()).toContain('capacitor-newer')
      release.resolve()
      await vi.advanceTimersByTimeAsync(100)
      edge.clear()
      const duringRepair = await (await request()).text()
      const removed = await digest({ product: 'plugin', repo: 'capacitor-example' })
      expect(duringRepair).toContain('capacitor-newer')
      expect(removed.status).toBe(400)
    }
    finally {
      release.resolve()
      await vi.advanceTimersByTimeAsync(1200)
      await first
    }
    expect(await (await request()).text()).toContain('capacitor-newer')
    edge.clear()
    expect(await (await request()).text()).toContain('capacitor-newer')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['KV', 'edge'])('repairs a late local catalog put after observing a newer %s snapshot', async (layer) => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<string>()
    const release = Promise.withResolvers<void>()
    const store = kv.put.getMockImplementation()!
    kv.put.mockImplementationOnce(async (key, value, options) => {
      started.resolve(key)
      await release.promise
      await store(key, value, options)
    })
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    const local = request()
    const key = await started.promise
    const newer = {
      __changelogCacheV: 1,
      freshUntil: Date.now() + 6 * 3600000 + 1000,
      value: [{ name: '@capgo/remote', repo: 'capacitor-remote' }],
    }
    await store(key, JSON.stringify(newer), { expirationTtl: 21601 })
    if (layer === 'edge') {
      const cache = await globalThis.caches.open('test')
      vi.spyOn(cache, 'match').mockResolvedValueOnce(Response.json(newer))
      vi.stubGlobal('caches', { open: async () => cache })
    }
    try {
      expect(await (await request()).text()).toContain('capacitor-remote')
    }
    finally {
      release.resolve()
      await vi.advanceTimersByTimeAsync(1200)
      await local
    }
    expect(JSON.parse(shared.get(key)!.value)).toEqual(newer)
    expect(kv.put).toHaveBeenCalledTimes(2)
  })

  it('uses an adopted catalog for both a failed search and its waiting reader', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return new Response(null, { status: 429 })
    })
    const owner = request()
    await started.promise
    const follower = request()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(1)
    kv.get.mockResolvedValueOnce({
      __changelogCacheV: 1,
      freshUntil: Date.now() + 7 * 3600000,
      value: [{ name: '@capgo/remote', repo: 'capacitor-remote' }],
    })
    expect(await (await request()).text()).toContain('capacitor-remote')
    release.resolve()
    await vi.advanceTimersByTimeAsync(500)
    for (const response of await Promise.all([owner, follower]))
      expect(await response.text()).toContain('capacitor-remote')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('keeps a successful search when its replacement snapshot has expired', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 86400000)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return Response.json({ total: 1, objects: [entry] })
    })
    const owner = request()
    await started.promise
    kv.get.mockResolvedValueOnce({ __changelogCacheV: 1, freshUntil: Date.now() + 100, value: [] })
    expect(await (await request()).json()).toEqual({ plugins: [] })
    await vi.advanceTimersByTimeAsync(101)
    release.resolve()
    expect(await (await owner).text()).toContain('capacitor-example')
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('uses the newer remote catalog for a displaced npm lookup', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return Response.json({ total: 1, objects: [entry] })
    }).mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    const delayed = request()
    await started.promise
    vi.setSystemTime(Date.now() + 15_001)
    expect((await request()).status).toBe(200)
    edge.clear()
    kv.get.mockResolvedValueOnce({
      __changelogCacheV: 1,
      freshUntil: Date.now() + 6 * 3600000 + 1000,
      value: [{ name: '@capgo/remote', repo: 'capacitor-remote' }],
    })
    expect(await (await request()).text()).toContain('capacitor-remote')
    release.resolve()
    expect(await (await delayed).text()).toContain('capacitor-remote')
  })

  it.each(['catalog', 'digest'])('uses the winning catalog for a superseded %s request', async (route) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const newer = { package: { name: '@capgo/newer', links: { repository: 'https://github.com/Cap-go/capacitor-newer' } } }
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return Response.json({ total: 1, objects: [entry] })
    }).mockResolvedValueOnce(Response.json({ total: 1, objects: [newer] }))
    const first = route === 'catalog' ? request() : digest({ product: 'plugin', repo: 'capacitor-example' })
    try {
      await withCacheDeadline(started.promise, 1000)
      vi.setSystemTime(Date.now() + 15_001)
      expect((await request()).status).toBe(200)
    }
    finally {
      release.resolve()
    }
    const response = await first
    if (route === 'catalog')
      expect(await response.text()).toContain('capacitor-newer')
    else
      expect(response.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(kv.put).toHaveBeenCalledOnce()
    expect(await (await request()).text()).toContain('capacitor-newer')
    edge.clear()
    expect(await (await request()).text()).toContain('capacitor-newer')
  })

  it('rejects overlapping pages even when duplicate packages are outside the scope', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ total: 251, objects: firstPage }))
      .mockResolvedValueOnce(Response.json({ total: 251, objects: [firstPage[1]] }))
      .mockResolvedValueOnce(Response.json({ total: 251, objects: firstPage }))
      .mockResolvedValueOnce(Response.json({ total: 251, objects: [firstPage[1]] }))
    expect((await request()).status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(shared.size).toBe(0)
    expect(edge.size).toBe(0)
  })

  it('restarts shifting pages once and caches only the consistent result', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ total: 251, objects: firstPage }))
      .mockResolvedValueOnce(Response.json({ total: 250, objects: [] }))
      .mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    expect((await request()).status).toBe(200)
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('from'))).toEqual(['0', '250', '0'])
    expect(kv.put).toHaveBeenCalledOnce()
  })

  it('shares one npm deadline across all pages', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    fetchMock.mockImplementationOnce(async () => {
      vi.setSystemTime(start + 9000)
      return Response.json({ total: 501, objects: firstPage })
    }).mockImplementationOnce(async () => {
      vi.setSystemTime(start + 15000)
      return Response.json({ total: 501, objects: page(250) })
    })
    expect((await request()).status).toBe(502)
    expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([10000, 6000])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(shared.size).toBe(0)
  })

  it.each([0, 1])('treats a search with no matching plugins as an outage (total %i)', async (total) => {
    fetchMock.mockImplementation(async () => Response.json({ total, objects: page(0).slice(0, total) }))
    expect((await request()).status).toBe(502)
    expect((await digest({ product: 'plugin', repo: 'capacitor-example' })).status).toBe(502)
    expect(lastError).toMatchObject({ cause: { error: 'changelog_plugins_failed' } })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(shared.size).toBe(0)
    expect(edge.size).toBe(0)
  })

  it('distinguishes a catalog outage from an unknown plugin without calling GitHub', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    const body = { product: 'plugin', repo: 'capacitor-unknown' }
    expect((await digest(body)).status).toBe(502)
    expect(lastError).toMatchObject({ cause: { error: 'changelog_plugins_failed' } })
    expect((await digest(body)).status).toBe(400)
    expect(lastError).toMatchObject({ cause: { error: 'invalid_changelog_repo' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('bounds stalled KV reads and writes for concurrent catalog requests', async () => {
    vi.useFakeTimers()
    const read = Promise.withResolvers<never>()
    const write = Promise.withResolvers<never>()
    const started = Promise.withResolvers<void>()
    kv.get.mockImplementationOnce(() => {
      started.resolve()
      return read.promise
    })
    kv.put.mockImplementationOnce(() => write.promise)
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    const requests = app.request('https://api.example.com/parallel-plugins', {}, { CHANNEL_SELF_STORE: kv })
    await started.promise
    await vi.advanceTimersByTimeAsync(2000)
    expect(await (await requests).json()).toEqual([200, 200])
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(kv.get).toHaveBeenCalledOnce()
    expect(kv.put).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries only the failed npm page and shares the complete catalog across locations', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ total: 251, objects: firstPage }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ total: 251, objects: [{ package: { ...entry.package, name: '@capgo/second' } }] }))
    expect(await (await request()).json()).toMatchObject({ plugins: [{ name: '@capgo/example' }, { name: '@capgo/second' }] })
    edge.clear()
    expect(await (await request()).json()).toMatchObject({ plugins: [{ name: '@capgo/example' }, { name: '@capgo/second' }] })
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('from'))).toEqual(['0', '250', '250'])
  })

  it('filters unrelated packages while retaining plugins identified by metadata', async () => {
    const helper = { name: '@capgo/helper', links: { repository: 'https://github.com/Cap-go/helper' } }
    fetchMock.mockResolvedValueOnce(Response.json({
      total: 3,
      objects: [
        { package: helper },
        { package: { ...helper, name: '@capgo/feature', keywords: ['capacitor'] } },
        { package: { ...helper, name: '@other/capacitor-feature' } },
      ],
    }))
    expect(await (await request()).json()).toMatchObject({ plugins: [{ name: '@capgo/feature' }] })
  })

  it('reads past two full pages with bounded requests', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ total: 501, objects: page(0) }))
      .mockResolvedValueOnce(Response.json({ total: 501, objects: page(250) }))
      .mockResolvedValueOnce(Response.json({ total: 501, objects: [entry] }))
    expect(await (await request()).json()).toMatchObject({ plugins: [{ name: '@capgo/example' }] })
    expect(fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get('from'))).toEqual(['0', '250', '500'])
    for (const [, options] of fetchMock.mock.calls)
      expect(options.signal).toBeInstanceOf(AbortSignal)
  })

  it.each([2, 1001])('rejects short or oversized searches without caching (total %i)', async (total) => {
    fetchMock.mockImplementation(async () => Response.json({ total, objects: [entry] }))
    expect((await request()).status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(total === 2 ? 2 : 1)
    expect(shared.size).toBe(0)
    expect(edge.size).toBe(0)
  })

  it('never caches partial results or retries a rate limit', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ total: 251, objects: firstPage }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
    expect((await request()).status).toBe(502)
    expect(lastError).toMatchObject({ cause: { error: 'changelog_plugins_failed' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(shared.size).toBe(0)
    expect(edge.size).toBe(0)
  })

  it('includes time spent publishing to KV in the initial edge lifetime', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    kv.put.mockImplementationOnce(async () => { vi.setSystemTime(start + 500) })
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
    expect((await request()).status).toBe(200)
    vi.setSystemTime(start + 6 * 3600000)
    expect((await request()).status).toBe(502)
  })

  it.each([0, 1])('rejects a late KV refill %i ms past the exact repository deadline', async (offset) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const start = Date.now()
    fetchMock.mockResolvedValueOnce(Response.json({ total: 1, objects: [entry] }))
    expect((await request()).status).toBe(200)
    edge.clear()
    const deadline = start + 6 * 3600000
    vi.setSystemTime(deadline - 1)
    expect((await request()).status).toBe(200)
    expect((await request()).status).toBe(200)
    expect(kv.get).toHaveBeenCalledTimes(2)
    vi.setSystemTime(deadline + offset)
    fetchMock.mockRejectedValue(new TypeError('network failure'))
    expect((await request()).status).toBe(502)
    expect(lastError).toMatchObject({ cause: { error: 'changelog_plugins_failed' } })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('shared changelog caching', () => {
  it('lets a second request finish while the first cache miss is still pending', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<string>()
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/:id', async (c) => {
      const id = c.req.param('id')
      return c.text(await cachedChangelog(c, {
        path: '/same-key',
        params: {},
        ttl: 60,
        load: async () => {
          if (id === 'first') {
            started.resolve()
            return release.promise
          }
          return id
        },
      }))
    })
    const first = isolated.request('/first')
    await started.promise
    try {
      expect(await (await withCacheDeadline(Promise.resolve(isolated.request('/second')), 1000)).text()).toBe('second')
    }
    finally {
      release.resolve('first')
      await first
    }
  })

  it('shares concurrent release and AI misses within one request, then reuses the summary for another user and colo', async () => {
    const response = await app.request('https://api.example.com/parallel-digest', { method: 'POST' }, { AI: ai, CHANNEL_SELF_STORE: kv })
    expect(await response.json()).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ aiGenerated: true })))
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(ai.run).toHaveBeenCalledOnce()
    expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/^changelog:digest:/), expect.any(String), { expirationTtl: 604800 })
    edge.clear()
    expect(await (await digest({}, {}, '00000000-0000-4000-8000-000000000002')).json()).toMatchObject({ aiGenerated: true })
    expect(ai.run).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('invalidates summaries for edited notes, models, locales and version bounds', async () => {
    await digest()
    notes = '### Bug Fixes\n* **android:** fix startup crash and preserve settings'
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 901_000)
    edge.clear()
    await digest()
    vi.stubEnv('CHANGELOG_MODEL', 'test-model')
    await digest()
    vi.unstubAllEnvs()
    await digest({ locale: 'fr' })
    await digest({ fromVersion: '8.0.1' })
    expect(ai.run).toHaveBeenCalledTimes(5)
  })

  it('canonicalizes context order so equivalent requests reuse one AI summary', async () => {
    await digest({ context: { platforms: ['ios', 'android'], features: ['delta', 'encryption'] } })
    await digest({ context: { features: ['encryption', 'delta'], platforms: ['android', 'ios', 'android'] } })
    expect(ai.run).toHaveBeenCalledOnce()
  })

  it('backs off briefly after AI failure and recovers instead of caching a fallback for a week', async () => {
    ai.run.mockResolvedValueOnce({ response: '' })
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: false })
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: false })
    expect(ai.run).toHaveBeenCalledOnce()
    expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/:backoff$/), expect.any(String), { expirationTtl: 60 })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
    expect(ai.run).toHaveBeenCalledTimes(2)
  })

  it('reserves separate AI quota slots when simultaneous misses read the same counter', { repeats: 1 }, async () => {
    const get = edge.get.bind(edge)
    vi.spyOn(edge, 'get').mockImplementation(url => new URL(url).pathname === '/private/changelog/ai-quota'
      ? { response: Response.json({ count: 19 }), expires: Date.now() + 3600000 }
      : get(url))
    const responses = await Promise.all([digest({ locale: 'de' }), digest({ locale: 'fr' })])
    expect(responses.map(r => r.status)).toEqual([200, 200])
    expect(ai.run).toHaveBeenCalledOnce()
  })

  it('shares completed release and AI results across a burst without sharing promises', async () => {
    const responses = await Promise.all(Array.from({ length: 10 }, () => digest()))
    for (const response of responses)
      expect(await response.json()).toMatchObject({ aiGenerated: true })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(ai.run).toHaveBeenCalledOnce()
  })

  it.each([[0, 1], [2500, 1], [7 * 86_400_000, 2]])('checks captured digest freshness after a %i ms miss when both writes fail', async (delay, calls) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const answer = ai.run.getMockImplementation()!
    ai.run.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return answer()
    })
    const first = digest()
    await started.promise
    kv.get.mockImplementationOnce(async () => {
      reading.resolve()
      await resume.promise
      return null
    })
    const second = digest()
    await reading.promise
    kv.put.mockRejectedValueOnce(new Error('KV unavailable'))
    vi.spyOn(edge, 'set').mockImplementation(() => { throw new Error('edge unavailable') })
    release.resolve()
    expect(await (await first).json()).toMatchObject({ aiGenerated: true })
    vi.setSystemTime(Date.now() + delay)
    resume.resolve()
    expect(await (await second).json()).toMatchObject({ aiGenerated: true })
    expect(ai.run).toHaveBeenCalledTimes(calls)
  })

  it('keeps the completed result when the publisher finishes during a follower sleep', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const answer = ai.run.getMockImplementation()!
    ai.run.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return answer()
    })
    const first = digest()
    await started.promise
    const second = digest()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(5))
    release.resolve()
    await first
    await vi.advanceTimersByTimeAsync(3200)
    expect(await (await second).json()).toMatchObject({ aiGenerated: true })
    expect(ai.run).toHaveBeenCalledOnce()
  })

  it('stops renewing a stalled inference and retries after backoff', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    ai.run.mockImplementationOnce(() => {
      started.resolve()
      return new Promise(() => {})
    })
    const stalled = digest()
    await started.promise
    await vi.advanceTimersByTimeAsync(60_001)
    expect(vi.getTimerCount()).toBe(0)
    expect(ai.run.mock.calls[0][2]?.signal.aborted).toBe(true)
    expect(await (await stalled).json()).toMatchObject({ aiGenerated: false })
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
    expect(ai.run).toHaveBeenCalledTimes(2)
  })

  it.each([0, 31_000])('returns an uncached deterministic digest while AI is still running after %i ms', async (delay) => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const answer = ai.run.getMockImplementation()!
    ai.run.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return answer()
    })
    const first = digest()
    try {
      await started.promise
      await vi.advanceTimersByTimeAsync(delay)
      const second = digest()
      await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(5))
      await vi.advanceTimersByTimeAsync(3200)
      expect(await (await second).json()).toMatchObject({ aiGenerated: false })
      expect(ai.run).toHaveBeenCalledOnce()
      expect(kv.put).toHaveBeenCalledOnce()
    }
    finally {
      release.resolve()
      await first
    }
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
  })

  it.each([
    { layer: 'KV', delay: 2001 },
    { layer: 'KV', delay: 9500 },
    { layer: 'edge', delay: 2001 },
  ])('repairs a late $layer write after publication ownership expires at $delay ms', async ({ layer, delay }) => {
    vi.useFakeTimers()
    const waitUntil = vi.fn<(task: Promise<unknown>) => void>()
    vi.stubGlobal('EdgeRuntime', { waitUntil })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    let lateWriteAt = 0
    if (layer === 'KV') {
      kv.put.mockImplementationOnce(async (key, value, options) => {
        started.resolve()
        await release.promise
        lateWriteAt = Date.now()
        shared.set(key, { value, expires: Date.now() + options.expirationTtl * 1000 })
      })
    }
    else {
      let startedFlag = false
      const open = globalThis.caches.open
      vi.stubGlobal('caches', {
        open: async () => {
          const cache = await open('test')
          const put = cache.put
          cache.put = async (key, response) => {
            if (!startedFlag) {
              startedFlag = true
              // Simulate a second location where KV has not propagated yet.
              shared.clear()
              started.resolve()
              await release.promise
            }
            return put(key, response)
          }
          return cache
        },
      })
    }
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    const first = request()
    try {
      await started.promise
      await vi.advanceTimersByTimeAsync(delay)
      expect((await first).status).toBe(200)
      expect(waitUntil).toHaveBeenCalledTimes(2)
      const pending = waitUntil.mock.calls[layer === 'KV' ? 0 : 1][0]
      expect(await Promise.race([pending, Promise.resolve('pending')])).toBe('pending')
      edge.clear()
      expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
      expect(kv.put).toHaveBeenCalledTimes(2)
      if (layer === 'KV') {
        kv.put.mockImplementationOnce(async (key, value, options) => {
          if (Date.now() - lateWriteAt < 1000 || options.expirationTtl < 60)
            throw new Error('Rejected by Workers KV')
          shared.set(key, { value, expires: Date.now() + options.expirationTtl * 1000 })
        })
      }
    }
    finally {
      release.resolve()
      await vi.advanceTimersByTimeAsync(600)
      if (layer === 'KV') {
        const repair = waitUntil.mock.calls[0][0]
        expect(await Promise.race([repair, Promise.resolve('pending')])).toBe('pending')
      }
      await vi.advanceTimersByTimeAsync(600)
      await Promise.all(waitUntil.mock.calls.map(([task]) => task))
    }
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
    edge.clear()
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
  })

  it.each(['initial', 'repair', 'promotion', 'second repair'])('protects the newest release during a late KV write (%s)', async (phase) => {
    vi.useFakeTimers()
    const tasks: Promise<unknown>[] = []
    vi.stubGlobal('EdgeRuntime', { waitUntil: (task: Promise<unknown>) => tasks.push(task) })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const store = kv.put.getMockImplementation()!
    kv.put.mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      await store(...args)
    })
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    const versions = ['8.1.0', '8.2.0']
    if (phase === 'repair' || phase === 'second repair')
      versions.push('8.3.0')
    if (phase === 'second repair')
      versions.push('8.4.0')
    for (const version of versions)
      fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: `capgo-${version}`, body: notes }]))
    const first = request()
    await started.promise
    await vi.advanceTimersByTimeAsync(2100)
    expect((await first).status).toBe(200)
    edge.clear()
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
    if (phase === 'promotion') {
      release.resolve()
      await vi.advanceTimersByTimeAsync(100)
      edge.clear()
      await request()
    }
    else if (phase === 'initial') {
      await vi.advanceTimersByTimeAsync(8000)
      release.resolve()
    }
    else {
      const finishRepair = Promise.withResolvers<void>()
      kv.put.mockImplementationOnce(async (...args) => {
        await finishRepair.promise
        await store(...args)
      })
      release.resolve()
      await vi.advanceTimersByTimeAsync(2200)
      expect(kv.put).toHaveBeenCalledTimes(3)
      edge.clear()
      shared.clear()
      expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.3.0' }] })
      await vi.advanceTimersByTimeAsync(2000)
      const finishSecond = Promise.withResolvers<void>()
      if (phase === 'second repair') {
        kv.put.mockImplementationOnce(async (...args) => {
          await finishSecond.promise
          await store(...args)
        })
      }
      finishRepair.resolve()
      if (phase === 'second repair') {
        await vi.advanceTimersByTimeAsync(2200)
        expect(kv.put).toHaveBeenCalledTimes(5)
        edge.clear()
        shared.clear()
        expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.4.0' }] })
        finishSecond.resolve()
      }
    }
    await vi.advanceTimersByTimeAsync(1200)
    await Promise.all(tasks)
    const version = versions.at(-1)
    if (phase === 'promotion')
      expect(await (await request()).json()).toMatchObject({ releases: [{ version }] })
    edge.clear()
    expect(await (await request()).json()).toMatchObject({ releases: [{ version }] })
    expect(fetchMock).toHaveBeenCalledTimes(versions.length)
  })

  it.each(['edge', 'KV'])('drops an expired %s backoff during the main recheck', async (layer) => {
    vi.useFakeTimers()
    const isolated = new Hono<MiddlewareKeyVariables>()
    const load = vi.fn(async () => 'recovered').mockResolvedValueOnce('fallback')
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/expired-backoff',
      params: {},
      persistent: true,
      ttl: 60,
      backoffValue: value => value === 'fallback',
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toBe('fallback')
    if (layer === 'KV')
      edge.clear()
    vi.setSystemTime(Date.now() + 59_900)
    const read = kv.get.getMockImplementation()!
    kv.get.mockResolvedValueOnce(null)
    if (layer === 'KV')
      kv.get.mockImplementationOnce(read)
    kv.get.mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 100)
      return null
    })
    expect(await (await request()).json()).toBe('recovered')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does not extend the main release deadline for a delayed follower', async () => {
    vi.useFakeTimers()
    const missed = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const checking = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const isolated = new Hono<MiddlewareKeyVariables>()
    const load = vi.fn(async () => 'fresh')
    isolated.get('/:key', async c => c.json(await cachedChangelog(c, {
      path: '/test/main-deadline', params: { key: c.req.param('key') },
      persistent: true, ttl: 60, staleTtl: 600,
      refresh: { leaseMs: 30_000, busy: () => 'busy' },
      load,
    })))
    const request = (key = 'main') => isolated.request('/' + key, {}, { CHANNEL_SELF_STORE: kv })
    kv.get.mockImplementationOnce(async () => {
      missed.resolve()
      await resume.promise
      return null
    })
    const owner = request()
    await missed.promise
    // An unrelated completed refresh triggers a main-key recheck.
    await request('other')
    kv.get.mockImplementationOnce(async () => {
      checking.resolve()
      await finish.promise
      return { __changelogCacheV: 1, freshUntil: Date.now() + 10, value: 'expiring' }
    })
    resume.resolve()
    await checking.promise
    kv.get.mockImplementationOnce(async () => {
      reading.resolve()
      await release.promise
      return null
    })
    const follower = request()
    await reading.promise
    finish.resolve()
    expect(await (await owner).json()).toBe('expiring')
    await vi.advanceTimersByTimeAsync(11)
    release.resolve()
    expect(await (await follower).json()).toBe('fresh')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it.each([4, 60])('rechecks the %i-second digest backoff before sharing with followers', async (ttl) => {
    vi.useFakeTimers()
    const missed = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const checking = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const load = vi.fn(async () => 'recovered').mockResolvedValueOnce('fallback')
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/lease-recheck',
      params: {},
      persistent: true,
      ttl,
      backoffValue: () => true,
      refresh: { leaseMs: 30_000, busy: () => 'busy' },
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    kv.get.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      missed.resolve()
      await resume.promise
      return null
    })
    const delayed = request()
    await missed.promise
    expect(await (await request()).json()).toBe('fallback')
    edge.clear()
    const read = kv.get.getMockImplementation()!
    kv.get.mockImplementationOnce(read).mockImplementationOnce(async () => {
      // Four earlier cache operations plus part of the final read.
      vi.setSystemTime(Date.now() + 4500)
      edge.clear()
      shared.clear()
      checking.resolve()
      await finish.promise
      return null
    })
    resume.resolve()
    await checking.promise
    const follower = request()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(8))
    finish.resolve()
    await vi.advanceTimersByTimeAsync(200)
    const expected = ttl === 4 ? 'recovered' : 'fallback'
    expect(await (await delayed).json()).toBe(expected)
    expect(await (await follower).json()).toBe(expected)
    expect(load).toHaveBeenCalledTimes(ttl === 4 ? 2 : 1)
  })

  it('keeps the original backoff deadline when KV requires a 60-second repair TTL', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const store = kv.put.getMockImplementation()!
    kv.put.mockImplementationOnce(async (key, value, options) => {
      started.resolve()
      await release.promise
      await store(key, value, options)
    })
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/:id', async c => c.json(await cachedChangelog(c, {
      path: '/test/repair-backoff',
      params: {},
      persistent: true,
      ttl: 60,
      backoffValue: () => true,
      load: async () => c.req.param('id'),
    })))
    const request = (id: string) => isolated.request(`/${id}`, {}, { CHANNEL_SELF_STORE: kv })
    const first = request('old')
    await started.promise
    await vi.advanceTimersByTimeAsync(1500)
    await first
    edge.clear()
    const published = Date.now()
    expect(await (await request('new')).json()).toBe('new')
    release.resolve()
    await vi.advanceTimersByTimeAsync(1200)
    expect(kv.put).toHaveBeenCalledTimes(3)
    const [, value, options] = kv.put.mock.calls[2]
    expect(options.expirationTtl).toBe(60)
    expect(JSON.parse(value)).toMatchObject({ value: 'new', freshUntil: published + 60_000 })
    edge.clear()
    vi.setSystemTime(published + 60_001)
    expect(await (await request('recovered')).json()).toBe('recovered')
  })

  it('prefers completed AI data over a late fallback during the main write', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const writing = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    ai.run.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return { response: '' }
    })
    const first = digest()
    await started.promise
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
    const put = kv.put.getMockImplementation()!
    kv.put.mockImplementationOnce(async (...args) => {
      writing.resolve()
      await finish.promise
      await put(...args)
    })
    const successor = digest()
    try {
      await writing.promise
      release.resolve()
      expect(await (await first).json()).toMatchObject({ aiGenerated: false })
      expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
      expect(ai.run).toHaveBeenCalledTimes(2)
    }
    finally {
      finish.resolve()
      await successor
    }
  })

  it('keeps the successful digest on edge and KV when a late AI call fails', async () => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    ai.run.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return { response: '' }
    })
    const first = digest()
    try {
      await withCacheDeadline(started.promise, 1000)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
      expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
    }
    finally {
      release.resolve()
      await first
    }
    expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/:backoff$/), expect.any(String), { expirationTtl: 60 })
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
    edge.clear()
    expect(await (await digest()).json()).toMatchObject({ aiGenerated: true })
    expect(ai.run).toHaveBeenCalledTimes(2)
  })

  it('waits for two healthy eight-second release pages on a cold miss', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockImplementation(async (url: string) => {
      started.resolve()
      await new Promise(resolve => setTimeout(resolve, 8000))
      const count = new URL(url).searchParams.get('page') === '1' ? 100 : 1
      return Response.json(Array.from({ length: count }, (_, i) => ({ tag_name: `capgo-8.2.${i}`, body: notes })))
    })
    const first = request()
    await started.promise
    const second = request()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(18_000)
    expect((await first).status).toBe(200)
    expect((await second).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(kv.put).toHaveBeenCalledOnce()
  })

  it.each(['edge miss', 'read', 'put'])('keeps fresh releases after a late KV promotion (%s)', async (phase) => {
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    await request()
    edge.clear()
    const oldSnapshot = JSON.parse([...shared.values()][0].value)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    if (phase === 'read') {
      kv.get.mockImplementationOnce(async (key) => {
        const old = JSON.parse(shared.get(key)!.value)
        started.resolve()
        await release.promise
        return old
      })
    }
    else {
      const open = globalThis.caches.open
      let blocked = false
      vi.stubGlobal('caches', {
        open: async () => {
          const cache = await open('test')
          if (phase === 'edge miss') {
            const match = cache.match
            cache.match = async (key) => {
              const result = await match(key)
              if (!blocked) {
                blocked = true
                started.resolve()
                await release.promise
              }
              return result
            }
            return cache
          }
          const put = cache.put
          cache.put = async (key, response) => {
            if (!blocked) {
              blocked = true
              started.resolve()
              await release.promise
            }
            return put(key, response)
          }
          return cache
        },
      })
    }
    const promotion = request()
    const fresh = { releases: [{ version: '8.2.0' }] }
    try {
      await withCacheDeadline(started.promise, 1000)
      kv.get.mockResolvedValueOnce(null)
      expect(await (await request()).json()).toMatchObject(fresh)
    }
    finally {
      if (phase === 'edge miss')
        kv.get.mockResolvedValueOnce(oldSnapshot)
      release.resolve()
      await promotion
    }
    shared.clear()
    expect(await (await request()).json()).toMatchObject(fresh)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('lets a healthy four-second release load fill both caches despite a late arrival', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockImplementation(async () => {
      started.resolve()
      await new Promise(resolve => setTimeout(resolve, 4000))
      return Response.json([{ tag_name: 'capgo-8.2.0', body: notes }])
    })
    const first = request()
    await started.promise
    await vi.advanceTimersByTimeAsync(3200)
    const second = request()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(4500)
    expect((await first).status).toBe(200)
    expect((await second).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(kv.put).toHaveBeenCalledOnce()
    expect(edge.size).toBe(1)
    edge.clear()
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
  })

  it('keeps the winning release refresh in edge and KV after a late success', async () => {
    const started = Promise.withResolvers<void>()
    const delayed = Promise.withResolvers<Response>()
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockImplementationOnce(() => {
      started.resolve()
      return delayed.promise
    }).mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    const first = request()
    const fresh = { releases: [{ version: '8.2.0' }] }
    try {
      await withCacheDeadline(started.promise, 1000)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 23_000)
      expect(await (await request()).json()).toMatchObject(fresh)
    }
    finally {
      delayed.resolve(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
    }
    await first
    expect(await (await request()).json()).toMatchObject(fresh)
    edge.clear()
    expect(await (await request()).json()).toMatchObject(fresh)
    expect(kv.put).toHaveBeenCalledTimes(1)
  })

  it.each([0, 2500])('shares a terminal release error across a %i ms overlapping miss and allows retries', async (delay) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await finish.promise
      return Response.json({}, { status: 404 })
    }).mockResolvedValueOnce(Response.json([{ tag_name: '8.2.0', body: notes }]))
    const publisher = request()
    await started.promise
    kv.get.mockImplementationOnce(async () => {
      reading.resolve()
      await resume.promise
      return null
    })
    const follower = request()
    await reading.promise
    finish.resolve()
    expect((await publisher).status).toBe(404)
    vi.setSystemTime(Date.now() + delay)
    resume.resolve()
    expect((await follower).status).toBe(404)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect((await request()).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([404, 429, 'malformed', 'aborted', 'non-array'])('shares a cold GitHub %s with current waiters only', async (failure) => {
    const status = typeof failure === 'number' ? failure : 502
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const failures: HTTPException[] = []
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/', async c => c.json(await getReleases(c, { repo: 'capgo.app', tagPrefix: 'capgo-' })))
    isolated.onError((error) => {
      if (!(error instanceof HTTPException))
        throw error
      failures.push(error)
      return error.getResponse()
    })
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockImplementation(async () => {
      started.resolve()
      await release.promise
      if (failure === 'malformed')
        return new Response('invalid json')
      if (failure === 'aborted')
        return new Response(new ReadableStream({ start: controller => controller.error(new Error('aborted')) }))
      if (failure === 'non-array')
        return Response.json({})
      return Response.json({}, { status, headers: { 'retry-after': '120' } })
    })
    const requests = Array.from({ length: 4 }, request)
    try {
      await withCacheDeadline(started.promise, 1000)
      await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(4))
    }
    finally {
      release.resolve()
    }
    expect((await Promise.all(requests)).map(response => response.status)).toEqual(Array.from({ length: 4 }, () => status))
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(new Set(failures).size).toBe(4)
    for (const failure of failures)
      expect(failure.cause).toEqual(failures[0].cause)
    if (status === 429)
      expect(failures[0].cause).toMatchObject({ moreInfo: { retryAfterSeconds: 120 } })
    if (status === 404) {
      expect(kv.put).toHaveBeenCalledOnce()
      expect(kv.put).toHaveBeenCalledWith(expect.stringMatching(/:rejected-through$/), expect.stringMatching(/^\d+$/), { expirationTtl: 604800 })
    }
    else {
      expect(kv.put).not.toHaveBeenCalled()
    }
    expect(edge.size).toBe(0)
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    expect((await request()).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('shares the stale backoff with callers already waiting for a failed release refresh', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockImplementation(async () => Response.json({}, { status: 503 }))
    await request()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 901_000)
    const responses = await Promise.all(Array.from({ length: 4 }, request))
    for (const response of responses)
      expect(await response.json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    // Initial fill and one failed refresh with its single transient retry.
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('rechecks a backoff miss that returns after the publisher has finished', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockImplementation(async () => Response.json({}, { status: 503 }))
    await request()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 901_000)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const open = globalThis.caches.open
    let blocked = false
    vi.stubGlobal('caches', {
      open: async () => {
        const cache = await open('test')
        const match = cache.match
        cache.match = async (key) => {
          const result = await match(key)
          if (!blocked && key instanceof Request && key.url.includes('__backoff')) {
            blocked = true
            started.resolve()
            await release.promise
          }
          return result
        }
        return cache
      },
    })
    const follower = request()
    try {
      await withCacheDeadline(started.promise, 1000)
      expect((await request()).status).toBe(200)
    }
    finally {
      release.resolve()
    }
    expect(await (await follower).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps a successor that finishes between polls when both release cache writes fail', async () => {
    vi.useFakeTimers()
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    const pending = Promise.withResolvers<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json([{ tag_name: '8.2.0', body: notes }]))
    const owner = request()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const follower = request()
    await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 25), { interval: 1 })
    timers.mockRestore()
    // Expire the original lease without waking the follower.
    vi.setSystemTime(Date.now() + 23_000)
    kv.put.mockRejectedValueOnce(new Error('KV unavailable'))
    vi.spyOn(edge, 'set').mockImplementation(() => { throw new Error('edge unavailable') })
    try {
      expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
      expect(shared.size).toBe(0)
      expect(edge.size).toBe(0)
      await vi.advanceTimersByTimeAsync(50)
      expect(await (await follower).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
    finally {
      pending.resolve(Response.json([{ tag_name: '8.0.0', body: notes }]))
      await owner
    }
  })

  it('rejects partial history when a successor returns 404 during the follower wait', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const load = vi.fn(async () => 'fresh').mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return 'partial'
    }).mockRejectedValueOnce(new HTTPException(404, { cause: { error: 'changelog_repo_not_found' } }))
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/partial-wait', params: {}, ttl: 60, staleTtl: 600,
      refresh: { leaseMs: 1000, busy: () => 'busy' },
      shouldCache: value => value !== 'partial',
      shouldUseStaleOnError: () => false,
      load,
    })))
    const request = () => isolated.request('/')
    const owner = request()
    await started.promise
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const follower = request()
    await vi.waitFor(() => expect(timers).toHaveBeenCalledWith(expect.any(Function), 25), { interval: 1 })
    timers.mockRestore()
    release.resolve()
    expect(await (await owner).json()).toBe('partial')
    expect((await request()).status).toBe(404)
    await vi.advanceTimersByTimeAsync(50)
    expect((await follower).status).toBe(404)
    expect(load).toHaveBeenCalledTimes(2)
    expect(await (await request()).json()).toBe('fresh')
  })

  it('prevents a displaced refresh from publishing stale backoff after a successor 404', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const isolated = new Hono<MiddlewareKeyVariables>()
    const load = vi.fn(async () => 'fresh').mockResolvedValueOnce('old').mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      throw new HTTPException(502)
    }).mockRejectedValueOnce(new HTTPException(404))
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/displaced', params: {}, persistent: true, ttl: 60, staleTtl: 600,
      refresh: { leaseMs: 1000, busy: () => 'busy' },
      shouldUseStaleOnError: error => error instanceof HTTPException && error.status === 502,
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toBe('old')
    vi.setSystemTime(Date.now() + 61_000)
    const delayed = request()
    await started.promise
    vi.setSystemTime(Date.now() + 1500)
    expect((await request()).status).toBe(404)
    release.resolve()
    expect((await delayed).status).toBe(502)
    expect(await (await request()).json()).toBe('fresh')
  })

  it.each([
    ['before', 'pending'],
    ['after', 'pending'],
    ['before', 'completed'],
    ['after', 'completed'],
    ['after', 'unavailable deletion'],
  ])('rejects backoff captured %s ownership with a %s 404', async (order, state) => {
    const fetching = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const checking = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.useFakeTimers()
    const isolated = new Hono<MiddlewareKeyVariables>()
    const load = vi.fn(async () => 'fresh').mockResolvedValueOnce('old')
      .mockRejectedValueOnce(new HTTPException(502))
      .mockImplementationOnce(async () => {
        fetching.resolve()
        await finish.promise
        throw new HTTPException(404, { cause: { error: 'changelog_not_found' } })
      })
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/missed-backoff', params: {}, persistent: true, ttl: 60, staleTtl: 600,
      refresh: { leaseMs: 1000, busy: () => 'busy' },
      shouldUseStaleOnError: error => error instanceof HTTPException && error.status === 502,
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toBe('old')
    vi.setSystemTime(Date.now() + 61_000)
    const published = Promise.withResolvers<void>()
    const settle = Promise.withResolvers<void>()
    const cache = await globalThis.caches.open('test')
    const put = cache.put
    vi.spyOn(cache, 'put').mockImplementationOnce(async (key, response) => {
      await put(key, response)
      published.resolve()
      await settle.promise
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const prior = request()
    await published.promise
    const startFollower = () => {
      const read = kv.get.getMockImplementation()!
      kv.get.mockImplementationOnce(read).mockImplementationOnce(async () => {
        checking.resolve()
        await resume.promise
        return null
      })
      return request()
    }
    const early = order === 'before' ? startFollower() : undefined
    if (early)
      await checking.promise
    settle.resolve()
    expect(await (await prior).json()).toBe('old')
    expect(await (await request()).json()).toBe('old')
    expect(load).toHaveBeenCalledTimes(2)
    kv.get.mockResolvedValueOnce(null)
    vi.spyOn(edge, 'get').mockReturnValueOnce(undefined).mockReturnValueOnce(undefined)
    const owner = request()
    await fetching.promise
    const follower = early ?? startFollower()
    await checking.promise
    const returned = vi.fn()
    void Promise.resolve(follower).then(returned)
    if (state === 'pending') {
      resume.resolve()
      await vi.advanceTimersByTimeAsync(50)
    }
    if (state === 'unavailable deletion')
      vi.spyOn(cache, 'delete').mockRejectedValue(new Error('edge deletion unavailable'))
    finish.resolve()
    expect(returned).not.toHaveBeenCalled()
    expect((await owner).status).toBe(404)
    resume.resolve()
    await vi.advanceTimersByTimeAsync(100)
    expect((await follower).status).toBe(404)
    expect(load).toHaveBeenCalledTimes(3)
    expect(await (await request()).json()).toBe('fresh')
  })

  it.each([
    ['KV', 'during edge read before'],
    ['KV', 'before'],
    ['KV', 'after'],
    ['edge', 'before'],
    ['edge', 'after'],
  ])('invalidates a successful %s write settling %s the successor 404', async (layer, order) => {
    vi.useFakeTimers()
    const isolated = new Hono<MiddlewareKeyVariables>()
    const fetching = Promise.withResolvers<void>()
    const reject = Promise.withResolvers<void>()
    const load = vi.fn(async () => 'fresh').mockResolvedValueOnce('old').mockImplementationOnce(async () => {
      fetching.resolve()
      await reject.promise
      throw new HTTPException(404, { cause: { error: 'changelog_repo_not_found' } })
    })
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/late-main', params: {}, persistent: true, ttl: 900, staleTtl: 3600,
      refresh: { leaseMs: 1000, busy: () => 'busy' },
      shouldUseStaleOnError: error => error instanceof HTTPException && error.status === 502,
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const cache = await globalThis.caches.open('test')
    const put = cache.put
    const store = kv.put.getMockImplementation()!
    if (layer === 'KV') {
      kv.put.mockImplementationOnce(async (...args) => {
        started.resolve()
        await release.promise
        await store(...args)
      })
      vi.spyOn(cache, 'put').mockRejectedValueOnce(new Error('edge unavailable'))
    }
    else {
      kv.put.mockRejectedValueOnce(new Error('KV unavailable'))
      vi.spyOn(cache, 'put').mockImplementationOnce(async (key, response) => {
        started.resolve()
        await release.promise
        await put(key, response)
      })
    }
    vi.stubGlobal('caches', { open: async () => cache })
    const delayed = request()
    await started.promise
    await vi.advanceTimersByTimeAsync(1100)
    expect(await (await delayed).json()).toBe('old')
    if (order === 'during edge read before') {
      vi.spyOn(cache, 'match').mockImplementationOnce(async () => {
        release.resolve()
        await vi.advanceTimersByTimeAsync(1)
        return undefined
      })
      kv.get.mockResolvedValueOnce(null)
    }
    const successor = request()
    await fetching.promise
    const captured = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let reader: Promise<Response> | Response | undefined
    if (order === 'before') {
      release.resolve()
      await vi.advanceTimersByTimeAsync(1)
      if (layer === 'KV') {
        const get = kv.get.getMockImplementation()!
        kv.get.mockImplementationOnce(async key => {
          const snapshot = await get(key)
          captured.resolve()
          await resume.promise
          return snapshot
        })
      }
      else {
        const match = cache.match
        vi.spyOn(cache, 'match').mockImplementationOnce(async key => {
          const snapshot = await match(key)
          captured.resolve()
          await resume.promise
          return snapshot
        })
      }
      reader = request()
      await captured.promise
    }
    reject.resolve()
    expect((await successor).status).toBe(404)
    if (reader) {
      const claimed = Promise.withResolvers<void>()
      const finish = Promise.withResolvers<void>()
      load.mockImplementationOnce(async () => {
        claimed.resolve()
        await finish.promise
        return 'fresh'
      })
      const recovery = request()
      await claimed.promise
      resume.resolve()
      try {
        expect((await reader).status).toBe(404)
      }
      finally {
        finish.resolve()
        await recovery
      }
    }
    release.resolve()
    await vi.advanceTimersByTimeAsync(1)
    expect(await (await request()).json()).toBe('fresh')
    await vi.advanceTimersByTimeAsync(1200)
    edge.clear()
    expect(await (await request()).json()).toBe('fresh')
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('invalidates an already dispatched stale backoff when a later refresh returns 404', async () => {
    vi.useFakeTimers()
    const isolated = new Hono<MiddlewareKeyVariables>()
    const load = vi.fn(async () => 'fresh').mockResolvedValueOnce('old')
      .mockRejectedValueOnce(new HTTPException(502))
      .mockRejectedValueOnce(new HTTPException(404))
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/late-backoff', params: {}, persistent: true, ttl: 60, staleTtl: 600,
      refresh: { leaseMs: 1000, busy: () => 'busy' },
      shouldUseStaleOnError: error => error instanceof HTTPException && error.status === 502,
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toBe('old')
    await vi.advanceTimersByTimeAsync(61_000)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const cache = await globalThis.caches.open('test')
    const put = cache.put
    vi.spyOn(cache, 'put').mockImplementationOnce(async (key, response) => {
      started.resolve()
      await release.promise
      return put(key, response)
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const remove = vi.spyOn(cache, 'delete')
    const delayed = request()
    try {
      await started.promise
      await vi.advanceTimersByTimeAsync(1100)
      expect(await (await delayed).json()).toBe('old')
      expect((await request()).status).toBe(404)
    }
    finally {
      release.resolve()
      await vi.advanceTimersByTimeAsync(1)
    }
    expect([...edge.keys()].some(url => url.includes('__backoff'))).toBe(true)
    expect(await (await request()).json()).toBe('fresh')
    expect(await (await request()).json()).toBe('fresh')
    expect(remove).not.toHaveBeenCalled()
  })

  it.each([
    { elapsed: 0, rejected: true, completed: false },
    { elapsed: 15_000, rejected: true, completed: false },
    { elapsed: 0, rejected: false, completed: false },
    { elapsed: 0, rejected: false, completed: true },
  ])('joins a successor during a follower rejection check %o', async ({ elapsed, rejected, completed }) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(200)
    vi.setSystemTime(Date.now() + 901_000)
    const retry = Promise.withResolvers<Response>()
    const fresh = Promise.withResolvers<Response>()
    const marker = Promise.withResolvers<boolean | null>()
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockReturnValueOnce(retry.promise)
      .mockReturnValueOnce(fresh.promise)
      .mockImplementation(async () => Response.json([{ tag_name: '8.3.0', body: notes }]))
    const owner = request()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    const reads = kv.get.mock.calls.length
    const follower = request()
    await vi.waitFor(() => expect(kv.get.mock.calls.length).toBeGreaterThan(reads))
    retry.resolve(Response.json({}, { status: 503 }))
    expect((await owner).status).toBe(200)
    edge.clear()
    kv.get.mockImplementationOnce(() => marker.promise)
    await vi.advanceTimersByTimeAsync(25)
    expect(kv.get.mock.calls.at(-2)?.[0]).toContain(':rejected:')
    const successor = request()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4))
    vi.setSystemTime(Date.now() + elapsed)
    const response = Response.json([{ tag_name: '8.2.0', body: notes }])
    if (completed) {
      fresh.resolve(response)
      await successor
    }
    marker.resolve(rejected ? true : null)
    await vi.advanceTimersByTimeAsync(1)
    if (!completed)
      fresh.resolve(response)
    await vi.advanceTimersByTimeAsync(50)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    for (const response of await Promise.all([successor, follower]))
      expect(await response.json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
  })

  it.each(['hit', 'miss'])('rejects captured stale history after a remote rejection and a backoff %s', async (state) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(200)
    const [mainKey, original] = [...shared.entries()][0]
    vi.setSystemTime(Date.now() + 901_000)
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockImplementation(async () => Response.json([{ tag_name: '8.2.0', body: notes }]))
    const writing = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const reading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const cache = await globalThis.caches.open('test')
    const put = cache.put
    const match = cache.match
    vi.stubGlobal('caches', { open: async () => cache })
    vi.spyOn(cache, 'put').mockImplementationOnce(async (key, response) => {
      await put(key, response)
      writing.resolve()
      await finish.promise
    })
    const owner = request()
    await writing.promise
    vi.spyOn(cache, 'match').mockImplementation(async (key) => {
      if (!(key instanceof Request) || !key.url.includes('__backoff'))
        return match(key)
      reading.resolve()
      await resume.promise
      return state === 'hit' ? match(key) : undefined
    })
    const follower = request()
    await reading.promise
    finish.resolve()
    expect((await owner).status).toBe(200)
    shared.set(`${mainKey}:rejected:${JSON.parse(original.value).generation}`, { value: 'true', expires: original.expires })
    resume.resolve()
    expect(await (await follower).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
  })

  it('shares stale releases while the backoff write crosses the original lease', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    const start = Date.now() + 901_000
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(start + 21_900)
        return Response.json({}, { status: 503 })
      })
      .mockResolvedValue(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    await request()
    clock.mockReturnValue(start)
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const open = globalThis.caches.open
    vi.stubGlobal('caches', {
      open: async () => {
        const cache = await open('test')
        const put = cache.put
        cache.put = async (key, response) => {
          if (String(key instanceof Request ? key.url : key).includes('__backoff')) {
            started.resolve()
            await release.promise
          }
          return put(key, response)
        }
        return cache
      },
    })
    const first = request()
    try {
      await withCacheDeadline(started.promise, 1000)
      clock.mockReturnValue(start + 22_100)
      expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
      expect(fetchMock).toHaveBeenCalledTimes(3)
    }
    finally {
      release.resolve()
      await first
    }
  })

  it('rechecks the main key when a refresh lands during a backoff read', async () => {
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    await request()
    clock.mockReturnValue(now + 901_000)
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    kv.get.mockImplementationOnce(async (key) => {
      const stale = JSON.parse(shared.get(key)!.value)
      shared.set(key, { value: JSON.stringify({ releases: [{ version: '8.2.0' }], truncated: false }), expires: Date.now() + 60000 })
      return stale
    })
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
  })

  it('uses the successful release refresh when an earlier request fails late', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
      .mockImplementationOnce(async () => {
        started.resolve()
        await release.promise
        return Response.json({}, { status: 503 })
      })
      .mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    expect((await request()).status).toBe(200)
    clock.mockReturnValue(now + 901_000)
    const first = request()
    const fresh = { releases: [{ version: '8.2.0' }] }
    try {
      await withCacheDeadline(started.promise, 1000)
      clock.mockReturnValue(now + 924_000)
      expect(await (await request()).json()).toMatchObject(fresh)
    }
    finally {
      release.resolve()
    }
    expect(await (await first).json()).toMatchObject(fresh)
    expect(await (await request()).json()).toMatchObject(fresh)
    edge.clear()
    expect(await (await request()).json()).toMatchObject(fresh)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })
})

describe('release fetch reliability', () => {
  it('returns missing repositories as 404 without reporting server errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Not Found' }, { status: 404 }))
    expect((await app.request('https://api.example.com/releases')).status).toBe(404)
    expect(log).not.toHaveBeenCalled()
  })

  it('backs off across anonymous repos while cached and authenticated releases remain available', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    expect((await app.request('https://api.example.com/releases')).status).toBe(200)
    fetchMock.mockResolvedValueOnce(Response.json({}, {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(now / 1000) + 120) },
    }))
    const limited = await app.request('https://api.example.com/public-github')
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(120)
    expect((await app.request('https://api.example.com/public-github')).status).toBe(429)
    expect((await app.request('https://api.example.com/releases')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    // A different uncached dependency shares the anonymous quota, but not the private token.
    expect((await app.request('https://api.example.com/plugin-releases')).status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(3) // npm metadata only
    expect((await app.request('https://api.example.com/console-releases')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    clock.mockReturnValue(now + 122_000)
    expect((await app.request('https://api.example.com/public-github')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(5)
    for (const [url, options] of fetchMock.mock.calls) {
      const parsed = new URL(url)
      if (parsed.hostname === 'api.github.com' && !parsed.pathname.startsWith('/repos/Cap-go/'))
        expect(options.headers).not.toHaveProperty('Authorization')
    }
  })

  it.each<{ status: number, headers: Record<string, string>, message: string, seconds: number }>([
    { status: 429, headers: { 'retry-after': '120', 'x-ratelimit-remaining': '20', 'x-ratelimit-reset': '9999999999' }, message: '', seconds: 120 },
    { status: 429, headers: { 'retry-after': 'invalid' }, message: '', seconds: 60 },
    { status: 403, headers: {}, message: 'You have exceeded a secondary rate limit.', seconds: 60 },
  ])('respects secondary backoff for $status and $seconds seconds', async ({ status, headers, message, seconds }) => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    fetchMock.mockResolvedValueOnce(Response.json({ message }, { status, headers }))
    const response = await app.request('https://api.example.com/public-github')
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe(String(seconds))
    clock.mockReturnValue(now + (seconds - 1) * 1000)
    expect((await app.request('https://api.example.com/public-github')).status).toBe(429)
    expect(fetchMock).toHaveBeenCalledOnce()
    clock.mockReturnValue(now + (seconds + 1) * 1000)
    expect((await app.request('https://api.example.com/public-github')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not treat permission failures as a shared anonymous rate limit', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Forbidden' }, { status: 403 }))
    expect((await app.request('https://api.example.com/public-github')).status).toBe(403)
    expect((await app.request('https://api.example.com/public-github')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['network', 'server', 'rate-limit'])('does not cache partial history after a later page has a %s failure', async (failure) => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const firstPage = Array.from({ length: 100 }, (_, i) => ({ tag_name: `8.1.${i}`, body: notes }))
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockResolvedValueOnce(Response.json(firstPage))
    if (failure === 'network')
      fetchMock.mockRejectedValueOnce(new Error('Connection failed'))
    else
      fetchMock.mockResolvedValueOnce(Response.json({}, { status: failure === 'server' ? 500 : 429 }))
    const response = await request()
    const payload = await response.json() as { truncated: boolean, releases: unknown[] }
    expect(payload.truncated).toBe(true)
    expect(payload.releases).toHaveLength(100)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(kv.put).not.toHaveBeenCalled()
    expect([...edge.keys()].some(key => new URL(key).pathname === '/private/changelog/releases')).toBe(false)

    // Recovery must be visible before the normal 15-minute release TTL expires.
    clock.mockReturnValue(now + 61_000)
    fetchMock.mockResolvedValueOnce(Response.json(firstPage))
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: '8.0.0', body: notes }]))
    const recovered = await (await request()).json() as { truncated: boolean, releases: unknown[] }
    expect(recovered.truncated).toBe(false)
    expect(recovered.releases).toHaveLength(101)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(kv.put).toHaveBeenCalledOnce()
    edge.clear()
    expect(await (await request()).json()).toEqual(recovered)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('shares successful history truncated only by the page limit', async () => {
    fetchMock.mockImplementation(async () => Response.json(Array.from({ length: 100 }, (_, i) => ({ tag_name: `8.1.${i}`, body: notes }))))
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    const payload = await (await request()).json()
    expect(payload).toMatchObject({ truncated: true })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(kv.put).toHaveBeenCalledOnce()
    edge.clear()
    expect(await (await request()).json()).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('reports an interrupted CHANGELOG body as a retryable release failure', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).hostname === 'registry.npmjs.org')
        return Response.json({ name: '@capacitor/camera', version: '8.1.0', repository: 'https://github.com/ionic-team/capacitor-camera' })
      if (url.includes('/contents/'))
        return new Response(new ReadableStream({ start: controller => controller.error(new Error('aborted')) }))
      return Response.json([])
    })
    const response = await app.request('https://api.example.com/plugin-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(response.status).toBe(502)
    expect(kv.put).not.toHaveBeenCalled()
  })

  it('does not cache an empty success when the CHANGELOG fallback is rate limited', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).hostname === 'registry.npmjs.org')
        return Response.json({ name: '@capacitor/camera', version: '8.1.0', repository: 'https://github.com/ionic-team/capacitor-camera' })
      return url.includes('/contents/') ? Response.json({}, { status: 429 }) : Response.json([])
    })
    const response = await app.request('https://api.example.com/plugin-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(response.status).toBe(429)
    expect(kv.put).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('authenticates Capgo release requests and reuses public notes across locations until expiry', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    fetchMock.mockResolvedValue(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/Cap-go/capgo.app/releases'), expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer fake-github-token' }),
    }))
    expect(kv.put).toHaveBeenCalledWith(expect.any(String), expect.any(String), { expirationTtl: 604800 })
    edge.clear()
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    expect(fetchMock).toHaveBeenCalledOnce()

    // Neither the shared cache nor its edge copy may keep notes fresh indefinitely.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 901_000)
    fetchMock.mockResolvedValue(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('logs rate-limit diagnostics without secrets, returns 429, and does not cache failed requests', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'untrusted upstream body' }, {
      status: 403,
      headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000', 'x-github-request-id': 'test-request' },
    }))
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(429)
    expect(log.mock.calls.flat()).toEqual(expect.arrayContaining([
      'Changelog GitHub release fetch failed', 'authenticated', true, 'rateLimitRemaining', '0', 'githubRequestId', 'test-request',
    ]))
    expect(JSON.stringify(log.mock.calls)).not.toContain('fake-github-token')
    expect(JSON.stringify(log.mock.calls)).not.toContain('untrusted upstream body')
    expect(kv.put).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('retries once on a transient GitHub 5xx or network error on page 1 and recovers', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    fetchMock
      .mockResolvedValueOnce(Response.json({ message: 'Bad Gateway' }, { status: 502 }))
      .mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.3.0', body: notes }]))
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.3.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    edge.clear()
    shared.clear()
    fetchMock
      .mockRejectedValueOnce(new Error('ETIMEDOUT'))
      .mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.4.0', body: notes }]))
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.4.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it.each(['available', 'unavailable'])('serves stale releases with KV %s during edge backoff, then recovers after expiry', async (kvStatus) => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const infoLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.1.0', body: notes }]))
    const request = () => app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })

    // Advance past the 15m freshness TTL; both GitHub attempts fail with 503.
    clock.mockReturnValue(now + 901_000)
    fetchMock
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    const staleResponse = await request()
    expect(staleResponse.status).toBe(200)
    expect(await staleResponse.json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(infoLog.mock.calls.flat()).toContain('Serving stale changelog cache after upstream failure')

    // Within the 60s stale-error edge backoff, GitHub is not hit again.
    if (kvStatus === 'unavailable')
      kv.get.mockRejectedValueOnce(new Error('KV unavailable'))
    clock.mockReturnValue(now + 930_000)
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // After the 60s backoff expires, recovery updates the cache with the newer release.
    clock.mockReturnValue(now + 962_000)
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.2.0', body: notes }]))
    expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(log).toHaveBeenCalled()
  })

  it('preserves a terminal error arriving during the final follower cache read', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/terminal-recheck',
      params: {},
      persistent: true,
      ttl: 60,
      staleTtl: 120,
      refresh: { leaseMs: 120_000, busy: () => 'busy' },
      load: async () => {
        started.resolve()
        await finish.promise
        throw new HTTPException(404, { cause: { error: 'changelog_not_found' } })
      },
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    const publisher = request()
    await started.promise
    kv.get.mockResolvedValueOnce(null).mockImplementationOnce(async () => {
      finish.resolve()
      await publisher
      return null
    })
    const follower = request()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(95_000)
    expect((await follower).status).toBe(404)
    expect((await publisher).status).toBe(404)
  })

  it('waits for a slow 404 before deciding whether followers may use stale releases', async () => {
    vi.useFakeTimers()
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: '8.1.0', body: notes }]))
    expect((await request()).status).toBe(200)
    vi.setSystemTime(Date.now() + 901_000)
    const started = Promise.withResolvers<void>()
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await new Promise(resolve => setTimeout(resolve, 5000))
      return Response.json({ message: 'Not Found' }, { status: 404 })
    })
    const publisher = request()
    await started.promise
    const follower = request()
    await vi.waitFor(() => expect(kv.get).toHaveBeenCalledTimes(3))
    await vi.advanceTimersByTimeAsync(7000)
    expect((await publisher).status).toBe(404)
    expect((await follower).status).toBe(404)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps a slow reader with its original cohort after abandoned readers expire', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const reading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const load = vi.fn(async () => 'later').mockResolvedValueOnce('original')
    const isolated = new Hono<MiddlewareKeyVariables>()
    isolated.get('/', async c => c.json(await cachedChangelog(c, {
      path: '/test/reader-expiry', params: {}, persistent: true, ttl: 600,
      refresh: { leaseMs: 1000, busy: () => 'busy' },
      load,
    })))
    const request = () => isolated.request('/', {}, { CHANNEL_SELF_STORE: kv })
    kv.get.mockImplementationOnce(async () => {
      reading.resolve()
      await resume.promise
      return null
    })
    const slow = request()
    await reading.promise
    expect(await (await request()).json()).toBe('original')
    vi.setSystemTime(Date.now() + 300_000)
    edge.clear()
    shared.clear()
    expect(await (await request()).json()).toBe('later')
    resume.resolve()
    expect(await (await slow).json()).toBe('original')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it.each(['missed', 'newer', 'transient failure', 'background failure'])('shares a 404 cutoff across isolates for %s', async (generation) => {
    vi.useFakeTimers()
    const background = generation === 'background failure'
    const tasks: Promise<unknown>[] = []
    const retry = background || generation === 'transient failure'
    vi.resetModules()
    const other = await import('../backend/functions/_backend/utils/changelog_cache.ts')
    const isolated = new Hono<MiddlewareKeyVariables>()
    const load = vi.fn(async () => 'old')
    isolated.get('/:colo', async (c) => {
      const lookup = c.req.param('colo') === 'a' ? cachedChangelog : other.cachedChangelog
      return c.json(await lookup(c, {
        path: '/test/remote-cutoff', params: { generation }, persistent: true, ttl: 60, staleTtl: 600,
        refresh: { leaseMs: 1000, busy: () => 'busy' },
        shouldUseStaleOnError: error => error instanceof HTTPException && error.status === 502,
        load,
      }))
    })
    const request = (colo = 'a') => isolated.request('/' + colo, {}, { CHANNEL_SELF_STORE: kv })
    expect(await (await request()).json()).toBe('old')
    vi.setSystemTime(Date.now() + 61_000)
    load.mockRejectedValueOnce(new HTTPException(502))
    expect(await (await request()).json()).toBe('old')
    const previous = new Map(edge)
    edge.clear()
    const [mainKey, original] = [...shared.entries()][0]
    if (generation === 'missed') {
      kv.get.mockRejectedValueOnce(new Error('KV read unavailable'))
    }
    else if (retry) {
      kv.put.mockRejectedValueOnce(new Error('marker unavailable'))
        .mockRejectedValueOnce(new Error('cutoff unavailable'))
    }
    else {
      const newer = JSON.parse(original.value)
      newer.generation = crypto.randomUUID()
      newer.publishedAt += 500
      newer.freshUntil += 500
      newer.value = 'intermediate'
      shared.set(mainKey, { ...original, value: JSON.stringify(newer) })
    }
    const started = Promise.withResolvers<void>()
    const reject = Promise.withResolvers<void>()
    load.mockImplementationOnce(async () => {
      started.resolve()
      await reject.promise
      throw new HTTPException(404, { cause: { error: 'changelog_repo_not_found' } })
    })
    if (background)
      vi.stubGlobal('EdgeRuntime', { waitUntil: (task: Promise<unknown>) => tasks.push(task) })
    const terminal = request('b')
    await started.promise
    const reads = kv.get.mock.calls.length
    const follower = retry ? request('b') : undefined
    if (follower)
      await vi.waitFor(() => expect(kv.get.mock.calls.length).toBeGreaterThan(reads))
    reject.resolve()
    if (follower) {
      const returned = vi.fn()
      void Promise.resolve(terminal).then(returned)
      void Promise.resolve(follower).then(returned)
      await vi.waitFor(() => expect(kv.put).toHaveBeenCalledTimes(3))
      await vi.advanceTimersByTimeAsync(1001)
      const early = returned.mock.calls.length
      await vi.advanceTimersByTimeAsync(1100)
      await Promise.all(tasks)
      expect(early).toBe(0)
      expect((await follower).status).toBe(404)
      if (background)
        expect(tasks).toHaveLength(2)
    }
    expect((await terminal).status).toBe(404)
    if (retry) {
      expect(kv.put).toHaveBeenCalledTimes(5)
      expect(shared.get(mainKey)).toEqual(original)
      expect(shared.has(`${mainKey}:rejected-through`)).toBe(true)
      expect(shared.has(`${mainKey}:rejected:${JSON.parse(original.value).generation}`)).toBe(true)
    }
    shared.set(mainKey, original)
    for (const [key, record] of previous)
      edge.set(key, record)
    load.mockRejectedValueOnce(new HTTPException(502))
    expect((await request()).status).toBe(502)
    vi.setSystemTime(Date.now() + 1000)
    load.mockResolvedValueOnce('new')
    expect(await (await request()).json()).toBe('new')
    vi.setSystemTime(Date.now() + 61_000)
    load.mockRejectedValueOnce(new HTTPException(502))
    expect(await (await request()).json()).toBe('new')
  })

  it.each(['rejected', 'unavailable'])('rechecks a stale backoff when its generation marker is %s', async (state) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(200)
    const [key, record] = [...shared.entries()][0]
    const marker = `${key}:rejected:${JSON.parse(record.value).generation}`
    vi.setSystemTime(Date.now() + 901_000)
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    expect((await request()).status).toBe(200)
    expect([...edge.keys()].some(url => url.includes('__backoff'))).toBe(true)
    const get = kv.get.getMockImplementation()!
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    kv.get.mockImplementation(async (id) => {
      if (id !== marker)
        return get(id)
      if (state === 'unavailable')
        throw new Error('marker unavailable')
      return true
    })
    try {
      fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: '8.2.0', body: notes }]))
      expect(await (await request()).json()).toMatchObject({ releases: [{ version: '8.2.0' }] })
      expect(fetchMock).toHaveBeenCalledTimes(4)
      if (state === 'unavailable')
        expect(JSON.stringify(log.mock.calls)).toContain('Changelog rejection check unavailable')
    }
    finally {
      kv.get.mockImplementation(get)
    }
  })

  it('checks a remote rejection marker before falling back to stale history', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(200)
    const [key, record] = [...shared.entries()][0]
    shared.set(`${key}:rejected:${JSON.parse(record.value).generation}`, { value: 'true', expires: record.expires })
    vi.setSystemTime(Date.now() + 901_000)
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    expect((await request()).status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('preserves a remote release published during a delayed 404 invalidation', async () => {
    vi.useFakeTimers()
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(200)
    const [key, record] = [...shared.entries()][0]
    await vi.advanceTimersByTimeAsync(901_000)
    const store = kv.put.getMockImplementation()!
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    kv.put.mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      await store(...args)
    })
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 404 }))
    const pending = request()
    await started.promise
    await vi.advanceTimersByTimeAsync(10)
    const newer = { ...JSON.parse(record.value), generation: crypto.randomUUID(), publishedAt: Date.now(), freshUntil: Date.now() + 900_000, value: { releases: [{ version: '8.2.0' }], truncated: false } }
    shared.set(key, { ...record, value: JSON.stringify(newer) })
    release.resolve()
    expect((await pending).status).toBe(404)
    expect(kv.delete).not.toHaveBeenCalled()
    expect(await (await request()).json()).toMatchObject(newer.value)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['successful', 'failed'])('does not revive history after a 404 and a %s KV rejection marker', async (deletion) => {
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: '8.1.0', body: notes }]))
    const request = () => app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(200)

    if (deletion === 'failed') {
      // Both writes and their one allowed retry fail.
      for (let attempt = 0; attempt < 4; attempt++)
        kv.put.mockRejectedValueOnce(new Error('KV unavailable'))
    }
    clock.mockReturnValue(now + 901_000)
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Not Found' }, { status: 404 }))
    expect((await request()).status).toBe(404)
    if (deletion === 'failed') {
      expect(kv.put).toHaveBeenCalledTimes(5)
      expect(shared.size).toBe(1)
    }
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    expect((await request()).status).toBe(502)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    fetchMock.mockResolvedValueOnce(Response.json([{ tag_name: '8.2.0', body: notes }]))
    const recovered = { releases: [{ version: '8.2.0' }] }
    expect(await (await request()).json()).toMatchObject(recovered)
    edge.clear()
    expect(await (await request()).json()).toMatchObject(recovered)
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('falls back to anonymous GitHub requests when GITHUB_TOKEN is rejected with 401', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'expired-github-token')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock
      .mockResolvedValueOnce(Response.json({ message: 'Bad credentials' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json([{ tag_name: 'capgo-8.5.0', body: notes }]))
    const response = await app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ releases: [{ version: '8.5.0' }] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][1].headers).toHaveProperty('Authorization', 'Bearer expired-github-token')
    expect(fetchMock.mock.calls[1][1].headers).not.toHaveProperty('Authorization')
    expect(JSON.stringify(log.mock.calls)).not.toContain('expired-github-token')
  })

  it.each([403, 410, 451])('maps unavailable external repository HTTP %i to 404 instead of 502', async (status) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Repository access blocked' }, { status }))
    const response = await app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(response.status).toBe(404)
    expect(log).not.toHaveBeenCalled()
  })

  it('suppresses alerts on persistent cold-cache GitHub 5xx outages but keeps alerting on unexpected Capgo 4xx', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    const outage = await app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(outage.status).toBe(502)
    expect((lastError as HTTPException).cause).toMatchObject({ suppressDiscordAlert: true })

    lastError = undefined
    fetchMock.mockResolvedValueOnce(Response.json({ message: 'Forbidden' }, { status: 403 }))
    const unexpected = await app.request('https://api.example.com/console-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(unexpected.status).toBe(502)
    expect((lastError as HTTPException).cause).toMatchObject({ suppressDiscordAlert: false })
  })

  it('reads legacy raw KV release entries written without a freshness envelope', async () => {
    // Start outside the seven-day rejection window of earlier repository tests.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 8 * 86400000)
    const url = 'https://api.example.com/private/changelog/releases?owner=ionic-team&repo=capacitor&prefix=&package=&monorepo=0&directory=&v=3'
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new URL(url).pathname + new URL(url).search))
    const kvKey = `changelog:digest:${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')}`
    shared.set(kvKey, {
      value: JSON.stringify({ releases: [{ version: '8.0.9', tag: '8.0.9', date: '', url: '', sections: [] }], truncated: false }),
      expires: Date.now() + 300_000,
    })
    const response = await app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ releases: [{ version: '8.0.9' }] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps fetching releases when the shared cache is unavailable', async () => {
    kv.get.mockRejectedValueOnce(new Error('KV unavailable'))
    kv.put.mockRejectedValueOnce(new Error('KV unavailable'))
    const response = await app.request('https://api.example.com/releases', {}, { CHANNEL_SELF_STORE: kv })
    expect(await response.json()).toMatchObject({ releases: [{ version: '8.1.0' }] })
  })
})

describe('public dependency sources', () => {
  it('summarizes third-party releases as their own dependency rather than a Capgo plugin', async () => {
    await digest({ product: 'dependency', repo: '@capacitor/camera' })
    expect(ai.run).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      messages: expect.arrayContaining([expect.objectContaining({ role: 'system', content: expect.stringContaining('a Capacitor dependency (ionic-team/capacitor-camera)') })]),
    }), { signal: expect.any(AbortSignal) })
  })

  it.each(['transport', '503', '403', 'oversized'])('preserves Markdown history on a %s contents failure', async (failure) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let unavailable = true
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).hostname === 'registry.npmjs.org')
        return Response.json({ name: '@capacitor/camera', version: '8.1.0', repository: 'https://github.com/ionic-team/capacitor-camera' })
      if (!url.includes('/contents/'))
        return Response.json([])
      if (!unavailable)
        return new Response('## [8.1.0] (2026-11-01)\n### Bug Fixes\n* Fix Android startup crash')
      if (failure === 'transport')
        throw new Error('contents unavailable')
      if (failure === 'oversized')
        return new Response('x'.repeat(1024 * 1024 + 1))
      return new Response(null, { status: Number(failure) })
    })
    const request = () => app.request('https://api.example.com/plugin-releases', {}, { CHANNEL_SELF_STORE: kv })
    expect((await request()).status).toBe(502)
    expect(kv.put).not.toHaveBeenCalled()
    unavailable = false
    const history = await (await request()).json()
    expect(history).toMatchObject({ releases: [{ version: '8.1.0' }] })
    vi.setSystemTime(Date.now() + 901_000)
    unavailable = true
    expect(await (await request()).json()).toEqual(history)
    expect(kv.put).toHaveBeenCalledOnce()
  })

  it('uses and caches CHANGELOG.md when a plugin has no GitHub Releases', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (new URL(url).hostname === 'registry.npmjs.org')
        return Response.json({ name: '@capacitor/camera', version: '8.1.0', repository: { url: 'git+https://github.com/ionic-team/capacitor-camera.git' } })
      if (url.includes('/contents/'))
        return new Response('## [8.1.0] (2026-11-01)\n### Bug Fixes\n* Fix Android startup crash')
      return Response.json([])
    })
    const request = () => app.request('https://api.example.com/plugin-releases', {}, { CHANNEL_SELF_STORE: kv })
    const payload = await (await request()).json()
    expect(payload).toMatchObject({ truncated: true, releases: [{ version: '8.1.0', sections: [{ type: 'fixed', items: ['Fix Android startup crash'] }] }] })
    expect(kv.put).toHaveBeenCalledOnce()
    await request()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    edge.clear()
    expect(await (await request()).json()).toEqual(payload)
    expect(fetchMock).toHaveBeenCalledTimes(4) // npm metadata is fetched again, release notes come from KV
    expect(ai.run).not.toHaveBeenCalled()
  })

  it('accepts npm GitHub coordinates and rejects credentials, other hosts and traversals', () => {
    expect(dependencySource({ name: '@capacitor/camera', version: '8.0.0', repository: { url: 'git+https://github.com/ionic-team/capacitor-camera.git' } })).toMatchObject({ owner: 'ionic-team', repo: 'capacitor-camera' })
    for (const url of ['https://github.com.evil.example/a/b', 'https://user:password@github.com/a/b', 'https://github.com/a/../../b', 'https://example.com/a/b'])
      expect(dependencySource({ name: 'test-plugin', version: '1.0.0', repository: url })).toBeNull()
  })

  it.each(['transport', 'json'])('shares npm %s failures with waiting callers only', async (failure) => {
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const request = () => app.request('https://api.example.com/dependency?name=%40capacitor%2Fcamera')
    fetchMock.mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      if (failure === 'transport')
        throw new TypeError('network unavailable')
      return new Response('invalid json')
    })
    const first = request()
    await started.promise
    const reads = vi.spyOn(edge, 'get')
    const others = [request(), request()]
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    release.resolve()
    const responses = await Promise.all([first, ...others])
    expect(responses.map(r => r.status)).toEqual([502, 502, 502])
    expect(fetchMock).toHaveBeenCalledOnce()
    expect((await request()).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each(['dependency', 'releases', 'slow releases'])('shares uncached %s outcomes with reads started before publication', async (kind) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const cache = await globalThis.caches.open('test')
    vi.spyOn(cache, 'match').mockImplementationOnce(async () => {
      started.resolve()
      await resume.promise
      return undefined
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const dependency = kind === 'dependency'
    const path = dependency ? 'dependency?name=%40capacitor%2Fcamera' : 'releases'
    const request = () => app.request(`https://api.example.com/${path}`, {}, { CHANNEL_SELF_STORE: kv })
    if (dependency)
      fetchMock.mockResolvedValueOnce(Response.json({}, { status: 404 }))
    else
      fetchMock.mockResolvedValueOnce(Response.json(Array.from({ length: 100 }, (_, i) => ({ tag_name: `8.1.${i}`, body: notes })))).mockRejectedValueOnce(new Error('offline'))
    const slow = request()
    await started.promise
    const fast = await request()
    if (kind === 'slow releases')
      vi.setSystemTime(Date.now() + 2550)
    resume.resolve()
    const result = await slow
    expect(fast.status).toBe(dependency ? 404 : 200)
    expect(result.status).toBe(fast.status)
    if (!dependency)
      expect(await result.json()).toMatchObject({ truncated: true })
    expect(fetchMock).toHaveBeenCalledTimes(dependency ? 1 : 2)
    expect((await request()).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(dependency ? 2 : 3)
  })

  it('coalesces overlapping dependency metadata misses', async () => {
    const request = () => app.request('https://api.example.com/dependency?name=%40capacitor%2Fcamera')
    const responses = await Promise.all(Array.from({ length: 5 }, request))
    expect(responses.map(r => r.status)).toEqual([200, 200, 200, 200, 200])
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('caches npm lookups and never forwards the GitHub token to external repositories', async () => {
    const url = 'https://api.example.com/dependency?name=%40capacitor%2Fcamera'
    await app.request(url)
    await app.request(url)
    expect(fetchMock).toHaveBeenCalledOnce()
    vi.stubEnv('GITHUB_TOKEN', 'fake-github-token')
    await app.request('https://api.example.com/releases')
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('/ionic-team/capacitor/releases'), expect.objectContaining({ headers: expect.not.objectContaining({ Authorization: expect.anything() }) }))
  })

  it('rejects non-package input before making an outbound request', async () => {
    await app.request('https://api.example.com/dependency?name=..%2Fsecret')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
