import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import {
  APP_LOG_ACTION_SAMPLE_RATES,
  APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  APP_LOG_TELEMETRY_SAMPLE_RATE,
  APP_LOG_VOLUME_SAMPLE_RATE,
  appLogDeviceKept,
  VERSION_USAGE_GET_COUNT_SQL,
  VERSION_USAGE_GET_SAMPLE_RATE,
  writeVersionUsageDataPoint,
} from '../supabase/functions/_backend/plugin_runtime/utils/appLogSampling.ts'
import { getAppStatus, setAppStatus } from '../supabase/functions/_backend/plugin_runtime/utils/appStatus.ts'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '../supabase/functions/_backend/plugin_runtime/utils/deviceDataCollection.ts'
import {
  queuePluginOrgMembersNotification,
  resetPluginNotificationQueueMemoryForTests,
} from '../supabase/functions/_backend/plugin_runtime/utils/plugin_notification_queue.ts'
import { markPluginStateServed } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'
import {
  decodeSnippetEdgeStat,
  SNIPPET_EDGE_STAT_HEADER,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import {
  setSnippetBlockedFill,
  SNIPPET_EDGE_ANSWERS_TAG,
  SNIPPET_EDGE_BLOCKED_ACTIONS,
  SNIPPET_EDGE_FILL_HEADER,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeAnswer.ts'

function createMemoryCache() {
  const store = new Map<string, Response>()
  const stats = { matches: 0, puts: 0, deletes: 0 }
  const cache = {
    async match(key: Request | string) {
      stats.matches++
      const url = typeof key === 'string' ? key : key.url
      return store.get(url)?.clone()
    },
    async put(key: Request | string, response: Response) {
      stats.puts++
      const url = typeof key === 'string' ? key : key.url
      store.set(url, response.clone())
    },
    async delete(key: Request | string) {
      stats.deletes++
      const url = typeof key === 'string' ? key : key.url
      return store.delete(url)
    },
  }
  return { cache, store, stats }
}

function makeTestContext(url = 'https://plugin.na.capgo.app/stats', env: Record<string, unknown> = {}) {
  const raw = new Request(url, { method: 'POST' })
  const pending: Promise<unknown>[] = []
  return {
    req: { raw, url, header: () => undefined },
    env,
    get: () => undefined,
    set: () => {},
    executionCtx: {
      waitUntil: (promise: Promise<unknown>) => {
        pending.push(promise)
      },
    },
    flush: () => Promise.all(pending),
  } as any
}

describe('wave 3 Cloudflare cost optimizations', () => {
  const originalCaches = (globalThis as { caches?: unknown }).caches
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    resetPluginNotificationQueueMemoryForTests()
  })

  afterEach(() => {
    ;(globalThis as { caches?: unknown }).caches = originalCaches
    globalThis.fetch = originalFetch
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  describe('appStatus cache dedupe and plugin-state skip', () => {
    it('skips getAppStatus Cache API lookup when plugin state serves the request', async () => {
      const mem = createMemoryCache()
      ;(globalThis as { caches?: unknown }).caches = {
        default: mem.cache,
        open: async () => mem.cache,
      }
      const c = makeTestContext('https://plugin.eu.capgo.app/updates')
      markPluginStateServed(c)

      const status = await getAppStatus(c, 'com.example.app')
      expect(status.cacheHit).toBe(false)
      expect(status.status).toBeNull()
      expect(mem.stats.matches).toBe(0)
    })

    it('skips redundant setAppStatus puts when existingStatus matches and dedupes within a batch request', async () => {
      const mem = createMemoryCache()
      ;(globalThis as { caches?: unknown }).caches = {
        default: mem.cache,
        open: async () => mem.cache,
      }
      const c = makeTestContext('https://plugin.na.capgo.app/stats')

      // First write on a cache miss writes once.
      await setAppStatus(c, 'com.example.app', 'cloud', true, false, DEFAULT_DEVICE_DATA_COLLECTION)
      await c.flush()
      expect(mem.stats.puts).toBe(1)

      // Repeated calls inside the same request (e.g. 50-event /stats batch) do not re-put.
      await Promise.all(Array.from({ length: 10 }, () => setAppStatus(c, 'com.example.app', 'cloud', true, false, DEFAULT_DEVICE_DATA_COLLECTION)))
      await c.flush()
      expect(mem.stats.puts).toBe(1)

      // A new request with a matching cached hit skips put completely.
      const c2 = makeTestContext('https://plugin.na.capgo.app/stats')
      const cached = await getAppStatus(c2, 'com.example.app')
      expect(cached.cacheHit).toBe(true)
      expect(cached.status).toBe('cloud')
      await setAppStatus(c2, 'com.example.app', 'cloud', true, false, DEFAULT_DEVICE_DATA_COLLECTION, cached)
      await c2.flush()
      expect(mem.stats.puts).toBe(1)

      // If a flag actually changed, setAppStatus writes the updated entry.
      await setAppStatus(c2, 'com.example.app', 'cloud', false, false, DEFAULT_DEVICE_DATA_COLLECTION, cached)
      await c2.flush()
      expect(mem.stats.puts).toBe(2)
    })
  })

  describe('plugin notification queue in-isolate LRU', () => {
    it('short-circuits repeat notification enqueues without hitting Cache API or KV again', async () => {
      const mem = createMemoryCache()
      ;(globalThis as { caches?: unknown }).caches = {
        default: mem.cache,
        open: async () => mem.cache,
      }
      const kvGet = vi.fn().mockResolvedValue(null)
      const kvPut = vi.fn().mockResolvedValue(undefined)
      const c = makeTestContext('https://plugin.eu.capgo.app/updates', {
        PLUGIN_NOTIFICATION_QUEUE: { get: kvGet, put: kvPut },
      })

      const item = {
        eventName: 'device:downgrade_blocked',
        preferenceKey: 'device_error' as const,
        eventData: { app_id: 'com.example.app' },
        orgId: 'org-1',
        uniqId: 'com.example.app',
        cron: '0 0 * * 0',
        audience: 'admins' as const,
      }

      expect(await queuePluginOrgMembersNotification(c, item)).toBe(true)
      expect(mem.stats.matches).toBe(1)
      expect(mem.stats.puts).toBe(1)
      expect(kvPut).toHaveBeenCalledTimes(1)

      // Subsequent calls for the same item hit isolate memory: 0 Cache API or KV calls.
      const repeatResults = await Promise.all(Array.from({ length: 5 }, () => queuePluginOrgMembersNotification(c, item)))
      expect(repeatResults).toEqual([true, true, true, true, true])
      expect(mem.stats.matches).toBe(1)
      expect(mem.stats.puts).toBe(1)
      expect(kvGet).toHaveBeenCalledTimes(2)
      expect(kvPut).toHaveBeenCalledTimes(1)
    })
  })

  describe('analytics Engine wave 3 sampling', () => {
    it('keeps higher-rate app_log cohorts as strict subsets of lower-rate cohorts and preserves critical actions unsampled', () => {
      expect(APP_LOG_ACTION_SAMPLE_RATES.app_launch_ready).toBe(APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
      expect(APP_LOG_ACTION_SAMPLE_RATES.native_app_version_changed).toBe(APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
      expect(APP_LOG_ACTION_SAMPLE_RATES.disableAutoUpdateUnderNative).toBe(APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
      expect(APP_LOG_ACTION_SAMPLE_RATES.setChannel).toBe(APP_LOG_TELEMETRY_SAMPLE_RATE)
      expect(APP_LOG_ACTION_SAMPLE_RATES.webview_javascript_error).toBe(APP_LOG_VOLUME_SAMPLE_RATE)

      // Critical actions for public live update metrics, delivery stats, and failure insights remain 100% unsampled.
      for (const action of ['get', 'set', 'set_next', 'reset', 'uninstall', 'app_crash', 'download_0', 'download_complete', 'download_manifest_start', 'download_zip_start', 'download_fail', 'set_fail', 'download_manifest_complete', 'download_zip_complete'])
        expect((APP_LOG_ACTION_SAMPLE_RATES as Record<string, number>)[action]).toBeUndefined()

      // Verify nested cohort subset invariant: 1-in-20 ⊂ 1-in-10 ⊂ 1-in-5.
      let kept20 = 0
      for (let i = 0; i < 2000; i++) {
        const deviceId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
        const in20 = appLogDeviceKept(deviceId, APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
        const in10 = appLogDeviceKept(deviceId, APP_LOG_TELEMETRY_SAMPLE_RATE)
        const in5 = appLogDeviceKept(deviceId, APP_LOG_VOLUME_SAMPLE_RATE)
        if (in20) {
          kept20++
          expect(in10).toBe(true)
          expect(in5).toBe(true)
        }
        if (in10)
          expect(in5).toBe(true)
      }
      expect(kept20).toBeGreaterThan(50)
      expect(kept20).toBeLessThan(160)
    })

    it('samples version_usage get writes at 1-in-10 with double1 weight while keeping install/uninstall/fail unsampled', async () => {
      expect(VERSION_USAGE_GET_COUNT_SQL).toBe(`sum(if(blob3 = 'get', _sample_interval * if(double1 > 0, double1, 1.0), 0.0))`)
      const points: Array<{ blobs: string[], doubles?: number[], indexes: string[] }> = []
      const dataset = { writeDataPoint: (point: { blobs: string[], doubles?: number[], indexes: string[] }) => points.push(point) }

      await writeVersionUsageDataPoint(dataset, '1.2.3', 'com.example.app', 'install', { id: 1, name: 'prod' })
      await writeVersionUsageDataPoint(dataset, '1.2.3', 'com.example.app', 'fail', { id: 1, name: 'prod' })
      await writeVersionUsageDataPoint(dataset, '1.2.3', 'com.example.app', 'uninstall', { id: 1, name: 'prod' })
      expect(points).toHaveLength(3)
      for (const point of points)
        expect(point.doubles).toBeUndefined()

      const getRandomSpy = vi.spyOn(crypto, 'getRandomValues')
      getRandomSpy.mockImplementationOnce((arr: any) => {
        arr[0] = 0
        return arr
      })
      await writeVersionUsageDataPoint(dataset, '1.2.3', 'com.example.app', 'get', { id: 1, name: 'prod' })
      expect(points).toHaveLength(4)
      expect(points[3]?.doubles).toEqual([VERSION_USAGE_GET_SAMPLE_RATE])

      getRandomSpy.mockImplementationOnce((arr: any) => {
        arr[0] = 0xFFFFFFFF
        return arr
      })
      await writeVersionUsageDataPoint(dataset, '1.2.3', 'com.example.app', 'get', { id: 1, name: 'prod' })
      expect(points).toHaveLength(4)
    })
  })

  describe('snippet wave 3 edge answers and cache put dedupe', () => {
    it('supports disableAutoUpdateUnderNative as a v7 blocked action', async () => {
      expect(SNIPPET_EDGE_BLOCKED_ACTIONS).toContain('disableAutoUpdateUnderNative')
      vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
      vi.stubEnv('SNIPPET_EDGE_ANSWER', 'on')

      const app = new Hono()
      app.post('/updates', async (c) => {
        await setSnippetBlockedFill(c, 'com.edge.app', { versionName: '1.0.0', keyId: null, planValidUntil: null }, {
          blockProviderInfraRequests: false,
          legacyChannelSelfStore: false,
          rule: { a: 'disableAutoUpdateUnderNative', vb: '2.0.0', pv: '8.54.2', ob: true },
        })
        return c.json({ error: 'disable_auto_update_under_native', message: 'Cannot revert under native version', moreInfo: { version: '1.0.0', old: '2.0.0', kind: 'blocked' } })
      })

      const res = await app.fetch(new Request('https://plugin.eu.capgo.app/updates', { method: 'POST' }), {
        CF_CACHE_PURGE_TOKEN: 'token',
        CF_ZONE_ID: 'zone-1',
        SNIPPET_EDGE_ANSWER: 'on',
      })
      const fillHeader = res.headers.get(SNIPPET_EDGE_FILL_HEADER)
      expect(fillHeader).toBeTruthy()
      expect(JSON.parse(decodeURIComponent(fillHeader!))).toMatchObject({
        v: 7,
        e: 'updates',
        n: '1.0.0',
        bl: { a: 'disableAutoUpdateUnderNative', vb: '2.0.0', pv: '8.54.2', ob: true },
      })

      const mem = createMemoryCache()
      ;(globalThis as { caches?: unknown }).caches = { default: mem.cache }

      // Seed mainFill with sb: true so snippet checks v7 blocked entry.
      const mainKey = 'https://plugin.capgo.app/__internal__/edge-v4/com.edge.app/updates/POST/ios/production'
      const mainFill = { v: 2, e: 'updates', n: '1.0.0', k: null, cs: false, sb: true, ks: 0, bps: 10000, ttl: 900, tags: SNIPPET_EDGE_ANSWERS_TAG, exp: Date.now() + 900_000, r: '{"ok":true}' }
      await mem.cache.put(mainKey, new Response(JSON.stringify({ fill: mainFill }), { headers: { 'X-Edge-Kind': 'answers' } }))

      const body = {
        app_id: 'com.edge.app',
        device_id: '00000000-0000-4000-8000-000000000001',
        platform: 'ios',
        version_name: 'builtin',
        version_build: '2.0.0',
        plugin_version: '8.54.2',
        defaultChannel: 'production',
        is_prod: true,
        is_emulator: false,
      }
      const workerFetch = vi.fn(async () => res.clone())
      globalThis.fetch = workerFetch as unknown as typeof fetch

      const makeReq = () => {
        const req = new Request('https://plugin.capgo.app/updates', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
          body: JSON.stringify(body),
        })
        Object.defineProperty(req, 'cf', { value: { colo: 'AMS', asn: 12345 }, configurable: true })
        return req
      }

      // First request misses blockedKey, invokes worker, and caches v7 fill.
      const first = await snippet.fetch(makeReq())
      expect(first.status).toBe(200)
      expect(workerFetch).toHaveBeenCalledTimes(1)

      // Second request is answered directly by the snippet with X-Capgo-Edge-Stat!
      const second = await snippet.fetch(makeReq())
      expect(second.status).toBe(200)
      expect(second.headers.get('X-Capgo-Edge')).toBe('answer')
      expect(workerFetch).toHaveBeenCalledTimes(1)
      const stat = decodeSnippetEdgeStat(second.headers.get(SNIPPET_EDGE_STAT_HEADER)!)
      expect(stat).toMatchObject({ e: 'updates', n: '1.0.0', a: 'disableAutoUpdateUnderNative' })
    })

    it('answers file-level *_fail stats at the edge while forwarding bundle-level *_fail and skipping redundant stats fill puts', async () => {
      const mem = createMemoryCache()
      ;(globalThis as { caches?: unknown }).caches = { default: mem.cache }

      const statsKey = 'https://plugin.capgo.app/__internal__/edge-v4/com.edge.app/stats/POST'
      const liveFill = { v: 2, e: 'stats', actions: ['ping'], ks: 0, bps: 10000, ttl: 900, tags: SNIPPET_EDGE_ANSWERS_TAG, exp: Date.now() + 850_000 }
      await mem.cache.put(statsKey, new Response(JSON.stringify({ fill: liveFill }), { headers: { 'X-Edge-Kind': 'answers' } }))
      const putsAfterSeed = mem.stats.puts

      const workerFetch = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          [SNIPPET_EDGE_FILL_HEADER]: encodeURIComponent(JSON.stringify({ v: 2, e: 'stats', actions: ['ping'], ks: 0, bps: 10000, ttl: 900, tags: SNIPPET_EDGE_ANSWERS_TAG })),
        },
      }))
      globalThis.fetch = workerFetch as unknown as typeof fetch

      const sendStats = (action: string, versionName: string) => {
        const req = new Request('https://plugin.capgo.app/stats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            app_id: 'com.edge.app',
            device_id: '00000000-0000-4000-8000-000000000002',
            platform: 'ios',
            version_name: versionName,
            version_build: '1.0.0',
            version_os: '17.0',
            plugin_version: '8.54.2',
            action,
            is_prod: true,
            is_emulator: false,
          }),
        })
        Object.defineProperty(req, 'cf', { value: { colo: 'AMS', asn: 12345 }, configurable: true })
        return snippet.fetch(req)
      }

      // File-level failure (with ':') is answered by the snippet without invoking the worker.
      const fileFailRes = await sendStats('download_manifest_file_fail', '1.2.3:main.js')
      expect(fileFailRes.headers.get('X-Capgo-Edge')).toBe('answer')
      expect(workerFetch).toHaveBeenCalledTimes(0)

      // Bundle-level failure (no ':') still reaches the worker, AND does not redundantly re-PUT the already-fresh stats fill.
      const bundleFailRes = await sendStats('download_fail', '1.2.3')
      expect(bundleFailRes.status).toBe(200)
      expect(workerFetch).toHaveBeenCalledTimes(1)
      expect(mem.stats.puts).toBe(putsAfterSeed)

      // Once the cached fill is past half TTL, a worker response refreshes it.
      const agingFill = { ...liveFill, exp: Date.now() + 100_000 }
      await mem.cache.put(statsKey, new Response(JSON.stringify({ fill: agingFill }), { headers: { 'X-Edge-Kind': 'answers' } }))
      const putsBeforeRefresh = mem.stats.puts
      await sendStats('download_fail', '1.2.3')
      expect(mem.stats.puts).toBe(putsBeforeRefresh + 1)
    })
  })
})
