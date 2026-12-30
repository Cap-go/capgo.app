import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'

const runtimeKeyOverride = vi.hoisted(() => ({ current: undefined as string | undefined }))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    getRuntimeKey: () => runtimeKeyOverride.current ?? actual.getRuntimeKey(),
  }
})

import { CACHE_QUOTA_READ_UNAVAILABLE, CacheHelper, canonicalApiCacheHostname } from '../backend/functions/_backend/utils/cache.ts'
import { deleteAppStatus, getAppStatus, setAppStatus } from '../backend/functions/_backend/utils/appStatus.ts'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '../backend/functions/_backend/utils/deviceDataCollection.ts'
import {
  clearFailedAuth,
  isAPIKeyRateLimited,
  isIPRateLimited,
  recordAPIKeyUsage,
  recordFailedAuth,
} from '../backend/functions/_backend/utils/rate_limit.ts'

const NON_PERSISTING_PROD_HOSTS = new Set(['api.capgo.app', 'api.capgo.com.cn'])

/**
 * Simulates the measured Cloudflare Cache API behavior in production where
 * `caches.default.put()` silently fails to persist entries keyed on
 * `api.capgo.app` / `api.capgo.com.cn`, while persisting `plugin.eu.capgo.app`
 * and other hosts normally.
 */
function createProdLikeCache() {
  const store = new Map<string, Response>()
  const droppedPuts: string[] = []
  const cache = {
    async match(key: Request | string) {
      const url = typeof key === 'string' ? key : key.url
      return store.get(url)?.clone()
    },
    async put(key: Request | string, response: Response) {
      const url = typeof key === 'string' ? key : key.url
      const hostname = new URL(url).hostname.toLowerCase()
      if (NON_PERSISTING_PROD_HOSTS.has(hostname)) {
        droppedPuts.push(url)
        return
      }
      store.set(url, response.clone())
    },
    async delete(key: Request | string) {
      const url = typeof key === 'string' ? key : key.url
      return store.delete(url)
    },
  }
  return { cache, store, droppedPuts }
}

function makeContext(url: string, headers: Record<string, string> = {}, env: Record<string, unknown> = {}): Context {
  const lowerHeaders = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return {
    req: {
      url,
      header: (name: string) => lowerHeaders[name.toLowerCase()],
    },
    env,
    get: (key: string) => (key === 'requestId' ? 'req-api-cache-canonical-host' : undefined),
    set: () => {},
  } as unknown as Context
}

afterEach(() => {
  runtimeKeyOverride.current = undefined
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('canonicalApiCacheHostname', () => {
  it('rewrites known non-persisting production API hosts onto plugin.eu.capgo.app', () => {
    expect(canonicalApiCacheHostname('api.capgo.app')).toBe('plugin.eu.capgo.app')
    expect(canonicalApiCacheHostname('API.CAPGO.APP')).toBe('plugin.eu.capgo.app')
    expect(canonicalApiCacheHostname('api.capgo.com.cn')).toBe('plugin.eu.capgo.app')
    expect(canonicalApiCacheHostname('Api.Capgo.Com.Cn')).toBe('plugin.eu.capgo.app')
  })

  it('keeps localhost, preprod, canonical, and self-hosted domains unchanged', () => {
    expect(canonicalApiCacheHostname('localhost')).toBe('localhost')
    expect(canonicalApiCacheHostname('127.0.0.1')).toBe('127.0.0.1')
    expect(canonicalApiCacheHostname('api.preprod.capgo.app')).toBe('api.preprod.capgo.app')
    expect(canonicalApiCacheHostname('plugin.eu.capgo.app')).toBe('plugin.eu.capgo.app')
    expect(canonicalApiCacheHostname('api.selfhosted.example')).toBe('api.selfhosted.example')
    expect(canonicalApiCacheHostname('capgo.internal.corp')).toBe('capgo.internal.corp')
  })
})

describe('CacheHelper.buildRequest canonical hostname normalization', () => {
  it('normalizes api.capgo.app and api.capgo.com.cn onto the same plugin.eu.capgo.app key while preserving path and params', () => {
    const prodHelper = new CacheHelper(makeContext('https://api.capgo.app/private/changelog?ignored=1'))
    const chinaHelper = new CacheHelper(makeContext('https://api.capgo.com.cn/private/changelog?ignored=2'))

    const prodKey = prodHelper.buildRequest('/private/changelog/releases', { repo: 'Cap-go/capgo', page: '1' })
    const chinaKey = chinaHelper.buildRequest('/private/changelog/releases', { repo: 'Cap-go/capgo', page: '1' })

    expect(prodKey.method).toBe('GET')
    expect(prodKey.url).toBe('https://plugin.eu.capgo.app/private/changelog/releases?repo=Cap-go%2Fcapgo&page=1')
    expect(chinaKey.url).toBe(prodKey.url)
  })

  it('preserves localhost (with port), preprod, and self-hosted origins verbatim', () => {
    const localKey = new CacheHelper(makeContext('http://localhost:8787/private/plan_prices?x=1'))
      .buildRequest('/plan-prices', { tier: 'pro' })
    expect(localKey.url).toBe('http://localhost:8787/plan-prices?tier=pro')

    const preprodKey = new CacheHelper(makeContext('https://api.preprod.capgo.app/private/public_stats'))
      .buildRequest('/public-stats', { scope: 'live' })
    expect(preprodKey.url).toBe('https://api.preprod.capgo.app/public-stats?scope=live')

    const selfHostedKey = new CacheHelper(makeContext('https://api.selfhosted.example/private/release_live'))
      .buildRequest('/.release-live-activity', { appId: 'com.example.app' })
    expect(selfHostedKey.url).toBe('https://api.selfhosted.example/.release-live-activity?appId=com.example.app')
  })
})

describe('CacheHelper persistence, round-trip, and deletion on production API hosts', () => {
  it('uses caches.default in the workerd runtime to store, read, and delete under https://plugin.eu.capgo.app/...', async () => {
    runtimeKeyOverride.current = 'workerd'
    const { cache, store, droppedPuts } = createProdLikeCache()
    const matchSpy = vi.spyOn(cache, 'match')
    const putSpy = vi.spyOn(cache, 'put')
    const deleteSpy = vi.spyOn(cache, 'delete')
    // Intentionally omit `open` so this test fails if resolveGlobalCache() does not use `caches.default`.
    vi.stubGlobal('caches', { default: cache })

    const apiHelper = new CacheHelper(makeContext('https://api.capgo.app/private/public_stats'))
    const cnHelper = new CacheHelper(makeContext('https://api.capgo.com.cn/private/public_stats'))
    const apiKey = apiHelper.buildRequest('/.public-stats', { scope: 'summary' })
    const cnKey = cnHelper.buildRequest('/.public-stats', { scope: 'summary' })

    expect(await apiHelper.matchJson(apiKey)).toBeNull()
    expect(await apiHelper.putJson(apiKey, { apps: 1234 }, 120)).toBe(true)
    expect(droppedPuts).toEqual([])
    expect([...store.keys()]).toEqual(['https://plugin.eu.capgo.app/.public-stats?scope=summary'])

    await expect(cnHelper.matchJson(cnKey)).resolves.toEqual({ apps: 1234 })

    await cnHelper.delete(cnKey)
    expect(store.size).toBe(0)
    await expect(apiHelper.matchJson(apiKey)).resolves.toBeNull()

    expect(matchSpy).toHaveBeenCalledTimes(3)
    expect(putSpy).toHaveBeenCalledTimes(1)
    expect(deleteSpy).toHaveBeenCalledTimes(1)
  })

  it('persists writes, serves hits across api.capgo.app and api.capgo.com.cn, and evicts on delete', async () => {
    const { cache, store, droppedPuts } = createProdLikeCache()
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })

    const apiHelper = new CacheHelper(makeContext('https://api.capgo.app/private/plan_prices'))
    const cnHelper = new CacheHelper(makeContext('https://api.capgo.com.cn/private/plan_prices'))
    const apiKey = apiHelper.buildRequest('/.plan-prices', { tier: 'scale' })
    const cnKey = cnHelper.buildRequest('/.plan-prices', { tier: 'scale' })

    expect(await apiHelper.matchJson(apiKey)).toBeNull()
    expect(await apiHelper.putJson(apiKey, { monthly: 499 }, 300)).toBe(true)
    expect(droppedPuts).toEqual([])
    expect([...store.keys()]).toEqual(['https://plugin.eu.capgo.app/.plan-prices?tier=scale'])

    await expect(apiHelper.matchJson(apiKey)).resolves.toEqual({ monthly: 499 })
    await expect(cnHelper.matchJson(cnKey)).resolves.toEqual({ monthly: 499 })
    await expect(apiHelper.matchJsonForQuota(apiKey)).resolves.toEqual({ monthly: 499 })
    expect(await apiHelper.matchJsonForQuota(apiHelper.buildRequest('/.missing'))).not.toBe(CACHE_QUOTA_READ_UNAVAILABLE)

    await cnHelper.delete(cnKey)
    expect(store.size).toBe(0)
    await expect(apiHelper.matchJson(apiKey)).resolves.toBeNull()
  })

  it('reads, writes, and deletes appStatus on the canonical host from api.capgo.app requests', async () => {
    const { cache, store, droppedPuts } = createProdLikeCache()
    const pending: Promise<unknown>[] = []
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
    vi.stubGlobal('EdgeRuntime', {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise)
      },
    })

    const apiCtx = makeContext('https://api.capgo.app/app')
    const cnCtx = makeContext('https://api.capgo.com.cn/app')

    await setAppStatus(apiCtx, 'com.example.canonical', 'cloud', false, true, DEFAULT_DEVICE_DATA_COLLECTION)
    await Promise.all(pending.splice(0))

    expect(droppedPuts).toEqual([])
    expect([...store.keys()]).toEqual(['https://plugin.eu.capgo.app/.app-status-v3?app_id=com.example.canonical'])

    const hit = await getAppStatus(cnCtx, 'com.example.canonical')
    expect(hit.cacheHit).toBe(true)
    expect(hit.status).toBe('cloud')

    await deleteAppStatus(apiCtx, 'com.example.canonical')
    expect(store.size).toBe(0)

    const afterDelete = await getAppStatus(apiCtx, 'com.example.canonical')
    expect(afterDelete.cacheHit).toBe(false)
    expect(afterDelete.status).toBeNull()
  })
})

describe('rate_limit.ts persistence on api.capgo.app / api.capgo.com.cn', () => {
  it('persists API key rate-limit counters across requests and blocks once limit is exceeded', async () => {
    const { cache, store, droppedPuts } = createProdLikeCache()
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
    vi.stubEnv('RATE_LIMIT_API_KEY', '3')

    const apiCtx = makeContext('https://api.capgo.app/bundle')
    const cnCtx = makeContext('https://api.capgo.com.cn/bundle')

    expect((await recordAPIKeyUsage(apiCtx, 42)).count).toBe(1)
    expect((await isAPIKeyRateLimited(apiCtx, 42)).limited).toBe(false)

    expect((await recordAPIKeyUsage(cnCtx, 42)).count).toBe(2)
    expect((await isAPIKeyRateLimited(apiCtx, 42)).limited).toBe(false)

    expect((await recordAPIKeyUsage(apiCtx, 42)).count).toBe(3)
    expect((await isAPIKeyRateLimited(cnCtx, 42)).limited).toBe(false)

    expect((await recordAPIKeyUsage(apiCtx, 42)).count).toBe(4)
    expect((await isAPIKeyRateLimited(apiCtx, 42)).limited).toBe(true)

    expect(droppedPuts).toEqual([])
    expect([...store.keys()]).toEqual(['https://plugin.eu.capgo.app/rate-limit/apikey?id=42'])
  })

  it('persists failed-auth IP rate-limit counters and clears them on the same canonical host', async () => {
    const { cache, droppedPuts } = createProdLikeCache()
    vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
    vi.stubEnv('RATE_LIMIT_FAILED_AUTH', '3')

    const apiCtx = makeContext('https://api.capgo.app/private/login', { 'cf-connecting-ip': '203.0.113.9' })
    const cnCtx = makeContext('https://api.capgo.com.cn/private/login', { 'cf-connecting-ip': '203.0.113.9' })

    await recordFailedAuth(apiCtx)
    await recordFailedAuth(cnCtx)
    expect((await isIPRateLimited(apiCtx)).limited).toBe(false)

    await recordFailedAuth(apiCtx)
    expect((await isIPRateLimited(cnCtx)).limited).toBe(true)

    await clearFailedAuth(apiCtx)
    expect((await isIPRateLimited(cnCtx)).limited).toBe(false)
    expect(droppedPuts).toEqual([])
  })
})
