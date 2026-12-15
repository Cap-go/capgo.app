import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app as prewarmRoute } from '../supabase/functions/_backend/plugin_runtime/private/plugin_state_prewarm.ts'
import { CacheHelper } from '../supabase/functions/_backend/plugin_runtime/utils/cache.ts'
import { onError } from '../supabase/functions/_backend/plugin_runtime/utils/on_error.ts'
import { PLUGIN_STATE_CACHE, resetPluginStateMemory, startPluginStateRequest } from '../supabase/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { applyPushedPluginStateApp, executionColo, prewarmBundles, prewarmOperations, prewarmPluginStateApp, prewarmSlotsForTests, shouldReplaceCachedGeneration } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStatePrewarm.ts'
import { PREWARM_CALL_TIMEOUT_MS, PREWARM_CLEANUP_RESERVE_MS, PREWARM_MAX_APPS } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStatePrewarmLimits.ts'
import { gzipBytesBounded, MAX_PUSH_PREWARM_BYTES, MAX_PUSH_PREWARM_COMPRESSED_BYTES, parsePushedPluginStatePayload, readPrewarmRequestBody, type PushedPluginStateApp } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStatePushPrewarm.ts'
import { buildPointerCacheRequest, POINTER_CACHE_PATH, startPluginStateReadMetrics } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateStore.ts'
import { pluginStateAppCacheTag } from '../supabase/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'
import { drainUpdatesCachePurge, app as purgeTrigger } from '../supabase/functions/_backend/triggers/updates_cache_purge.ts'
import { PLUGIN_REGIONS } from '../supabase/functions/_backend/utils/pluginRegionTargets.ts'
import { oversizeReverseDomainAppId } from './analytics-engine-index-limit.unit.test.ts'
import { isPinnedPlacement, measuredPlacement, pluginStatePrewarmForwardUrl, pluginStatePrewarmTargets, pushInflightBytesForTests, PrewarmNotConfigured, prewarmPluginStateRegions, PUSH_ASSEMBLY_MAX_CONNECTIONS, schedulePluginStatePrewarm } from '../supabase/functions/_backend/utils/pluginStatePrewarm.ts'

// Node by default; a test sets 'workerd' to run as a Cloudflare worker.
const runtime = vi.hoisted(() => ({ key: null as string | null }))
vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return { ...actual, getRuntimeKey: () => runtime.key ?? actual.getRuntimeKey() }
})

const APP_ID = 'com.example.prewarm'
const OWNER = '00000000-0000-4000-8000-000000000001'
const APP_URL = `https://plugin.na.capgo.app/.plugin-state-app-v2?app_id=${APP_ID}`
// Region targets come from this file's stubs only, never from the parent environment.
const inheritedTargets = process.env.PLUGIN_REGION_TARGETS

beforeEach(() => {
  delete process.env.PLUGIN_REGION_TARGETS
  runtime.key = null
  // Only the forwarding tests forward: never toward a URL the parent environment set.
  vi.stubEnv('CLOUDFLARE_FUNCTION_URL', '')
  // crypto.subtle settles on the real event loop, outside fake timers, so a busy
  // CI runner could let the fake clock run ahead of it. Hash synchronously
  // instead: the same digest, settled within the awaited microtasks.
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    const name = (typeof algorithm === 'string' ? algorithm : algorithm.name).toLowerCase().replace('-', '')
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    const digest = createHash(name).update(Buffer.from(bytes)).digest()
    return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength) as ArrayBuffer
  })
})

afterEach(() => {
  // Undo this file's stubs first, then put back what the parent environment had.
  vi.unstubAllEnvs()
  if (inheritedTargets === undefined)
    delete process.env.PLUGIN_REGION_TARGETS
  else
    process.env.PLUGIN_REGION_TARGETS = inheritedTargets
  resetPluginStateMemory()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function channelRow(id: number, bundle: { id: number, name: string }, rollout: { id: number | null, name?: string } = { id: null }) {
  return {
    channels: { id, name: `channel-${id}`, allow_dev: true, allow_prod: true, allow_emulator: true, allow_device: true, ios: true, android: true, electron: true, public: id === 1, allow_device_self_set: false },
    version: { id: bundle.id, name: bundle.name },
    rolloutVersion: rollout,
    version_ref: bundle.id,
    owner_org: OWNER,
  }
}

function appDoc(channels = [channelRow(1, { id: 11, name: '1.0.0' }, { id: 12, name: '1.1.0' })], manifestIds = [11]) {
  return {
    f: 1,
    app_id: APP_ID,
    built_at: 1,
    exists: true,
    owner: { owner_org: OWNER, block_provider_infra_requests: false },
    plan: { has_credits: false, customer_id: null, stripe: null },
    channels,
    overrides: {},
    manifest_ids: manifestIds,
  }
}

/** R2 pointers and immutable KV values, published like the writer does. */
function providers() {
  const pointers = new Map<string, unknown>()
  const values = new Map<string, unknown>()
  const env = {
    PLUGIN_STATE: { get: vi.fn(async (key: string) => values.get(key) ?? null) },
    PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => pointers.has(key) ? { json: async () => pointers.get(key) } : null) },
  }
  async function publish(logicalKey: string, generation: string, value: unknown) {
    const kvKey = await pluginStateImmutableKey(logicalKey, generation)
    pointers.set(logicalKey, { f: 1, generation, kvKey })
    values.set(kvKey, value)
  }
  return { env, publish }
}

/** Cache API stand-in keyed by URL, keeping the stored headers. */
function memoryCache() {
  const entries = new Map<string, { body: string, headers: Headers }>()
  const cache = {
    match: vi.fn(async (request: Request) => {
      const entry = entries.get(request.url)
      return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
    }),
    put: vi.fn(async (request: Request, response: Response) => { entries.set(request.url, { body: await response.text(), headers: new Headers(response.headers) }) }),
    delete: vi.fn(async (request: Request) => entries.delete(request.url)),
  }
  vi.stubGlobal('caches', { open: async () => cache, default: cache })
  return { cache, entries }
}

/** Route `AbortSignal.timeout()` through the active fake `setTimeout` clock. */
function stubFakeAbortSignalTimeout() {
  return vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms)
    return controller.signal
  })
}

async function publishApp(publish: (key: string, generation: string, value: unknown) => Promise<void>, doc = appDoc()) {
  await publish(await pluginStateAppKey(APP_ID), '5', doc)
  await publish(await pluginStateVersionKey(APP_ID, '1.0.0'), '5', { id: 11, owner_org: OWNER, deleted: false })
  await publish(await pluginStateVersionKey(APP_ID, '1.1.0'), '5', { id: 12, owner_org: OWNER, deleted: false })
  await publish(pluginStateManifestKey(11), '5', { f: 1, built_at: 1, version_id: 11, app_id: APP_ID, deleted: false, entries: [], sizes: [] })
}

async function onRegionalHost<T>(env: Record<string, unknown>, run: (c: any) => Promise<T>) {
  const app = new Hono()
  let result: T | undefined
  app.all('*', async (c) => {
    result = await run(c)
    return c.json({ ok: true })
  })
  await app.request('https://plugin.na.capgo.app/updates', { method: 'POST' }, env)
  return result as T
}

describe('plugin state prewarm (regional worker)', () => {
  it('writes the app, bundle-name and manifest documents device requests read, then serves them without provider reads', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', '1%')
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)

    const result = await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    expect(result).toEqual({ app_id: APP_ID, revision: '5', cached: 4, error: undefined })
    expect(cache.put).toHaveBeenCalledTimes(4)

    // A device of this region, in the KV cohort, now reads only the cache.
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    env.PLUGIN_STATE_POINTERS.get.mockClear()
    env.PLUGIN_STATE.get.mockClear()
    const session = await onRegionalHost(env, c => startPluginStateRequest(c, APP_ID, 'device'))
    expect(session?.doc.app_id).toBe(APP_ID)
    expect(await session?.appVersion('1.1.0', false)).toMatchObject({ id: 12 })
    expect(await session?.manifestEntries(11)).toEqual([])
    expect(env.PLUGIN_STATE_POINTERS.get).not.toHaveBeenCalled()
    expect(env.PLUGIN_STATE.get).not.toHaveBeenCalled()
  })

  it('keeps entries that already hold the published generation', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    cache.put.mockClear()
    env.PLUGIN_STATE.get.mockClear()

    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ revision: '5', cached: 0 })
    expect(cache.put).not.toHaveBeenCalled()
    // Already-warm entries skip KV reads completely.
    expect(env.PLUGIN_STATE.get).not.toHaveBeenCalled()

    // A new publication replaces only what changed.
    await publish(await pluginStateAppKey(APP_ID), '6', { ...appDoc(), built_at: 2 })
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ revision: '6', cached: 1 })
  })

  it('counts only confirmed cache writes', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    cache.put.mockRejectedValue(new Error('cache unavailable'))
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ app_id: APP_ID, cached: 0, error: 'plugin state missing: cache write failed' })
  })

  it('never replaces a cached entry with an older or equal generation', async () => {
    expect(shouldReplaceCachedGeneration(undefined, null)).toBe(true)
    expect(shouldReplaceCachedGeneration(undefined, '5')).toBe(true)
    expect(shouldReplaceCachedGeneration(null, '5')).toBe(true)
    expect(shouldReplaceCachedGeneration(null, null)).toBe(false)
    expect(shouldReplaceCachedGeneration('5', null)).toBe(false)
    expect(shouldReplaceCachedGeneration('5', '5')).toBe(false)
    expect(shouldReplaceCachedGeneration('6', '5')).toBe(false)
    expect(shouldReplaceCachedGeneration('10', '9')).toBe(false)
    expect(shouldReplaceCachedGeneration('9', '10')).toBe(true)
    expect(shouldReplaceCachedGeneration('garbage', '5')).toBe(true)

    // A device request stored generation 6 while this prewarm still read generation 5.
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    const appRequestUrl = 'https://plugin.na.capgo.app/.plugin-state-app-v2?app_id=com.example.prewarm'
    entries.set(appRequestUrl, { body: JSON.stringify({ v: { ...appDoc(), built_at: 2 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
    await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    expect(entries.get(appRequestUrl)?.headers.get('X-Plugin-State-Revision')).toBe('6')
    expect(cache.put.mock.calls.some(([request]) => request.url === appRequestUrl)).toBe(false)
  })

  it('rewrites the newer generation when one lands between its lookup and its put', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    const appRequestUrl = 'https://plugin.na.capgo.app/.plugin-state-app-v2?app_id=com.example.prewarm'
    const match = cache.match.getMockImplementation()!
    let raced = false
    cache.match.mockImplementation(async (request: Request) => {
      const found = await match(request)
      if (request.url === appRequestUrl && !raced) {
        raced = true
        // After this lookup missed: generation 6 is published and a device request caches it.
        await publish(appKey, '6', { ...appDoc(), built_at: 6 })
        entries.set(appRequestUrl, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      }
      return found
    })

    // Four distinct keys (app, two bundle names, one manifest): the repaired app key counts once.
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ revision: '6', cached: 4, error: undefined })
    // The stale generation 5 put replaced 6 for a moment; the pointer check wrote 6 back.
    const appPuts = cache.put.mock.calls.filter(([request]) => request.url === appRequestUrl)
    expect(appPuts).toHaveLength(2)
    expect(entries.get(appRequestUrl)?.headers.get('X-Plugin-State-Revision')).toBe('6')
  })

  it('gives up with an error when the publication keeps moving', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    const { entries } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    let generation = 5
    const get = env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
      // Every read of the app pointer sees one newer publication.
      if (key === appKey)
        await publish(appKey, String(++generation), { ...appDoc(), built_at: generation })
      return get(key)
    })
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ error: 'plugin state missing: publication kept moving during the prewarm' })
    // Out of retries: nothing it wrote is left behind; devices refill from the pointer.
    expect(entries.has(APP_URL)).toBe(false)
  })

  it('deletes its entry when the pointer check after the write fails', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { entries } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    const get = env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
    let appReads = 0
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
      if (key === appKey && ++appReads === 2)
        throw new Error('R2 unavailable')
      return get(key)
    })
    // The written entry was removed, so nothing counts as warmed.
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ cached: 0, error: 'plugin state missing: publication check after write unavailable' })
    expect(entries.has(APP_URL)).toBe(false)
  })

  it('checks a write that lands after its timeout and replaces it when a newer generation exists', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    const put = cache.put.getMockImplementation()!
    let delayed = false
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (request.url !== APP_URL || delayed)
        return put(request, response)
      delayed = true
      // Past the prewarm's 500 ms write timeout, generation 6 is published and cached...
      await new Promise(resolve => setTimeout(resolve, 550))
      await publish(appKey, '6', { ...appDoc(), built_at: 6 })
      entries.set(APP_URL, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      // ...then the stale generation 5 write finally lands over it.
      await new Promise(resolve => setTimeout(resolve, 50))
      return put(request, response)
    })
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    // Run past the delayed write (600 ms) and its background check.
    for (let step = 0; step < 80; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(25)
    }
    expect(await pending).toMatchObject({ error: 'plugin state missing: cache write timed out' })
    // The background check saw the pointer at 6, removed the stale 5 and wrote 6.
    expect(cache.delete).toHaveBeenCalledOnce()
    expect(entries.get(APP_URL)?.headers.get('X-Plugin-State-Revision')).toBe('6')
  })

  it('repairs a moved pointer by rewriting even when the delete fails', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    cache.delete.mockRejectedValue(new Error('delete failed'))
    const appKey = await pluginStateAppKey(APP_ID)
    const match = cache.match.getMockImplementation()!
    let raced = false
    cache.match.mockImplementation(async (request: Request) => {
      const found = await match(request)
      if (request.url === APP_URL && !raced) {
        raced = true
        await publish(appKey, '6', { ...appDoc(), built_at: 6 })
        entries.set(APP_URL, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      }
      return found
    })
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ revision: '6', error: undefined })
    expect(cache.delete).toHaveBeenCalled()
    expect(entries.get(APP_URL)?.headers.get('X-Plugin-State-Revision')).toBe('6')
  })

  it('says the entry was not removed when both the pointer check and the delete fail', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    cache.delete.mockRejectedValue(new Error('delete failed'))
    const appKey = await pluginStateAppKey(APP_ID)
    const get = env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
    let appReads = 0
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
      if (key === appKey && ++appReads === 2)
        throw new Error('R2 unavailable')
      return get(key)
    })
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({
      error: 'plugin state missing: publication check after write unavailable; entry not removed, it expires with its TTL',
    })
  })

  it('overwrites a late stale write with the newer generation when the delete fails', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    cache.delete.mockRejectedValue(new Error('delete failed'))
    const appKey = await pluginStateAppKey(APP_ID)
    const put = cache.put.getMockImplementation()!
    let delayed = false
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (request.url !== APP_URL || delayed)
        return put(request, response)
      delayed = true
      await new Promise(resolve => setTimeout(resolve, 550))
      await publish(appKey, '6', { ...appDoc(), built_at: 6 })
      entries.set(APP_URL, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      await new Promise(resolve => setTimeout(resolve, 50))
      return put(request, response)
    })
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    for (let step = 0; step < 80; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(25)
    }
    expect(await pending).toMatchObject({ error: 'plugin state missing: cache write timed out' })
    // The stale 5 landed over 6 and could not be deleted; the background check wrote 6 back.
    expect(cache.delete).toHaveBeenCalled()
    expect(entries.get(APP_URL)?.headers.get('X-Plugin-State-Revision')).toBe('6')
  })

  it('says the entry was not removed when the delete fails and the repair write cannot happen', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    cache.delete.mockRejectedValue(new Error('delete failed'))
    const appKey = await pluginStateAppKey(APP_ID)
    const match = cache.match.getMockImplementation()!
    let raced = false
    cache.match.mockImplementation(async (request: Request) => {
      const found = await match(request)
      if (request.url === APP_URL && !raced) {
        raced = true
        await publish(appKey, '6', { ...appDoc(), built_at: 6 })
        entries.set(APP_URL, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      }
      return found
    })
    // Generation 6's KV value has not propagated to this location yet.
    const kvGet = env.PLUGIN_STATE.get.getMockImplementation()!
    const generation6 = await pluginStateImmutableKey(appKey, '6')
    env.PLUGIN_STATE.get.mockImplementation(async (key: string) => key === generation6 ? null : kvGet(key))
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({
      error: 'plugin state missing: published value not propagated; entry not removed, it expires with its TTL',
    })
  })

  it('logs a late write whose reconciliation fails', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    const put = cache.put.getMockImplementation()!
    let delayed = false
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (request.url !== APP_URL || delayed)
        return put(request, response)
      delayed = true
      await new Promise(resolve => setTimeout(resolve, 600))
      return put(request, response)
    })
    // The pointer becomes unreadable before the late write lands, and so does the delete.
    const get = env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
    let appReads = 0
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
      if (key === appKey && ++appReads >= 2)
        throw new Error('R2 unavailable')
      return get(key)
    })
    cache.delete.mockRejectedValue(new Error('delete failed'))
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    for (let step = 0; step < 60; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(25)
    }
    expect(await pending).toMatchObject({ error: 'plugin state missing: cache write timed out' })
    const line = log.mock.calls.find(args => args.includes('plugin state prewarm late write not reconciled'))
    expect(line).toBeDefined()
    expect(line!.join(' ')).toContain('entry not removed, it expires with its TTL')
  })

  it('stops at the operation budget shared by every app and retry of a call', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    // Pointer, pointer body, KV value, cache lookup, then no budget left for the write.
    const ops = prewarmOperations(4)
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000, ops))).toMatchObject({ cached: 0, error: 'plugin state missing: prewarm operation budget exhausted' })
    expect(ops.used).toBe(4)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('does not repair while a cleanup delete is still pending, and stays inside its budget', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    cache.delete.mockImplementation(() => new Promise<never>(() => {}))
    const appKey = await pluginStateAppKey(APP_ID)
    const match = cache.match.getMockImplementation()!
    let raced = false
    cache.match.mockImplementation(async (request: Request) => {
      const found = await match(request)
      if (request.url === APP_URL && !raced) {
        raced = true
        await publish(appKey, '6', { ...appDoc(), built_at: 6 })
        entries.set(APP_URL, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      }
      return found
    })
    const startedAt = Date.now()
    let settledAt = Number.NaN
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID, startedAt + 6000)).then((result) => {
      settledAt = Date.now()
      return result
    })
    for (let step = 0; step < 80; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(await pending).toMatchObject({ cached: 0, error: 'plugin state missing: publication moved during the prewarm; entry removal still pending' })
    // The stalled delete is abandoned at the call budget, not waited on.
    expect(settledAt - startedAt).toBeLessThanOrEqual(6000)
    // One app put only: no repair write that the pending delete could later remove.
    expect(cache.put.mock.calls.filter(([request]) => request.url === APP_URL)).toHaveLength(1)
  })

  it('registers timed-out pull-mode deletion with background waitUntil', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    const { env, publish } = providers()
    const { cache, entries } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    const match = cache.match.getMockImplementation()!
    let raced = false
    cache.match.mockImplementation(async (request: Request) => {
      const found = await match(request)
      if (request.url === APP_URL && !raced) {
        raced = true
        await publish(appKey, '6', { ...appDoc(), built_at: 6 })
        entries.set(APP_URL, { body: JSON.stringify({ v: { ...appDoc(), built_at: 6 } }), headers: new Headers({ 'X-Plugin-State-Revision': '6' }) })
      }
      return found
    })
    const baseDelete = cache.delete.getMockImplementation()!
    cache.delete.mockImplementation(async (request: Request) => {
      if (request.url === APP_URL)
        await new Promise(resolve => setTimeout(resolve, 1_500))
      return baseDelete(request)
    })
    const waitUntilPromises: Promise<unknown>[] = []
    const app = new Hono()
    let outcome: unknown
    app.all('*', async (c) => {
      outcome = await prewarmPluginStateApp(c, APP_ID, Date.now() + 1_000)
      return c.json({ ok: true })
    })
    const pending = app.request(
      'https://plugin.na.capgo.app/updates',
      { method: 'POST' },
      env,
      { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
    )
    await vi.advanceTimersByTimeAsync(1_100)
    await pending
    expect(outcome).toMatchObject({ error: expect.stringContaining('entry removal still pending') })
    expect(waitUntilPromises.length).toBeGreaterThan(0)
    expect(entries.has(APP_URL)).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await Promise.all(waitUntilPromises)
    expect(entries.has(APP_URL)).toBe(false)
    runtime.key = null
  })

  it('frees a connection slot when a binding call throws synchronously', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    memoryCache()
    const env = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn(() => { throw new Error('binding unavailable') }) } }
    const ops = prewarmOperations()
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000, ops))).toMatchObject({ cached: 0, error: 'binding unavailable' })
    expect(ops.connections.open).toBe(0)
  })

  it('reports an entry as not removed when its cleanup delete never starts', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    const appKey = await pluginStateAppKey(APP_ID)
    const get = env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
    let appReads = 0
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
      if (key === appKey && ++appReads === 2)
        throw new Error('R2 unavailable')
      return get(key)
    })
    // Pointer, body, KV value, lookup, put, then the failing pointer check: no
    // operation is left for the cleanup delete, so nothing is in flight.
    const ops = prewarmOperations(6)
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000, ops))).toMatchObject({
      error: 'plugin state missing: publication check after write unavailable; entry not removed, it expires with its TTL',
    })
    expect(cache.delete).not.toHaveBeenCalled()
  })

  it('never admits a slot past its deadline, on the free path or on a handoff', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { acquire, release } = prewarmSlotsForTests
    const slots = { open: 0, waiting: [] as (() => boolean)[] }
    // A free slot is not taken once the deadline has passed.
    expect(await acquire(slots, 1, Date.now() - 1)).toBe(false)
    expect(slots.open).toBe(0)
    // A waiter whose deadline passed (its timer not fired yet) declines the
    // handed-off slot, which is then freed instead of leaking.
    expect(await acquire(slots, 1, Date.now() + 1000)).toBe(true)
    const late = acquire(slots, 1, Date.now() + 100)
    vi.setSystemTime(Date.now() + 150)
    release(slots)
    expect(await late).toBe(false)
    expect(slots.open).toBe(0)
  })

  it('keeps a cache lookup on its connection slot until cache.match settles', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    // The lookup gives up at 500 ms; cache.match only settles at 800 ms.
    cache.match.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(undefined), 800)))
    const ops = prewarmOperations()
    let openAtGiveUp = -1
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000, ops)).then((result) => {
      openAtGiveUp = ops.connections.open
      return result
    })
    for (let step = 0; step < 6; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(await pending).toMatchObject({ error: 'plugin state missing: cache lookup unavailable' })
    // Still counted while cache.match runs, released once it settles.
    expect(openAtGiveUp).toBe(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(ops.connections.open).toBe(0)
  })

  it('cancels an R2 pointer body that arrives after its read gave up, or whose read was refused', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    memoryCache()
    // A pointer that only arrives after the 2 s read timeout.
    const cancel = vi.fn(async () => undefined)
    const late = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn(() => new Promise(resolve => setTimeout(() => resolve({ json: vi.fn(), body: { cancel } }), 2500))) } }
    const pending = onRegionalHost(late, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000))
    for (let step = 0; step < 30; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(await pending).toMatchObject({ error: 'plugin state missing: publication index timed out' })
    expect(cancel).toHaveBeenCalledOnce()
    vi.useRealTimers()
    // A pointer whose body read is refused: the operation budget only covered the get.
    const refusedCancel = vi.fn(async () => undefined)
    const json = vi.fn()
    const refused = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn(async () => ({ json, body: { cancel: refusedCancel } })) } }
    expect(await onRegionalHost(refused, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000, prewarmOperations(1)))).toMatchObject({ error: 'plugin state missing: prewarm operation budget exhausted' })
    expect(json).not.toHaveBeenCalled()
    expect(refusedCancel).toHaveBeenCalledOnce()
  })

  it('does nothing while KV reads are off in the region', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toEqual({ app_id: APP_ID, revision: null, cached: 0, skipped: 'disabled' })
    expect(env.PLUGIN_STATE_POINTERS.get).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('caches the miss of an unpublished app for the document TTL', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env } = providers()
    const { cache } = memoryCache()
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toEqual({ app_id: APP_ID, revision: null, cached: 1, skipped: 'unpublished' })
    expect(cache.put).toHaveBeenCalledOnce()
    // Misses live as long as documents: the next publication purges both.
    const [, stored] = cache.put.mock.calls[0] as unknown as [Request, Response]
    expect(stored.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
  })

  it('does not write when the cache lookup fails or times out', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { env, publish } = providers()
    const { cache } = memoryCache()
    await publishApp(publish)
    cache.match.mockRejectedValue(new Error('cache unavailable'))
    expect(await onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))).toMatchObject({ cached: 0, error: 'plugin state missing: cache lookup unavailable' })
    expect(cache.put).not.toHaveBeenCalled()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    cache.match.mockImplementation(() => new Promise<never>(() => {}))
    let settled = false
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID)).finally(() => { settled = true })
    for (let step = 0; step < 40 && !settled; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(await pending).toMatchObject({ cached: 0, error: 'plugin state missing: cache lookup unavailable' })
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('reports a provider read that misses the prewarm budget instead of throwing', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    memoryCache()
    const env = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn(() => new Promise<never>(() => {})) } }
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID))
    await vi.advanceTimersByTimeAsync(2001)
    expect(await pending).toMatchObject({ app_id: APP_ID, revision: null, cached: 0, error: expect.stringContaining('timed out') })
  })

  it('lists each served bundle once, skipping builtin and missing bundles, within the cap', () => {
    const rows: Record<string, unknown>[] = [
      channelRow(1, { id: 11, name: '1.0.0' }, { id: 11, name: '1.0.0' }),
      channelRow(2, { id: 12, name: 'builtin' }),
      { ...channelRow(3, { id: 13, name: '1.3.0' }), version: { id: null } },
      ...Array.from({ length: 12 }, (_, index) => channelRow(10 + index, { id: 100 + index, name: `2.${index}.0` })),
    ]
    const bundles = prewarmBundles(appDoc(rows as ReturnType<typeof channelRow>[]) as any)
    expect(bundles[0]).toEqual({ id: 11, name: '1.0.0' })
    expect(bundles.map(bundle => bundle.name)).not.toContain('builtin')
    expect(bundles).toHaveLength(8)
  })
})

describe('execution data center', () => {
  it('reads the colo from Cloudflare\'s trace, and is null when it cannot', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fl=1\nh=cloudflare.com\ncolo=NRT\nloc=JP\n')))
    expect(await executionColo()).toBe('NRT')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fl=1\nloc=JP\n')))
    expect(await executionColo()).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('colo=NRT', { status: 503 })))
    expect(await executionColo()).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('timed out')
    }))
    expect(await executionColo()).toBeNull()
  })
})

describe('plugin state prewarm route', () => {
  // The route's only fetch: Cloudflare's trace, which names the data center it runs in.
  const trace = vi.fn(async (url: string) => {
    expect(url).toBe('https://cloudflare.com/cdn-cgi/trace')
    return new Response('fl=1\nh=cloudflare.com\ncolo=CMH\nloc=US\n')
  })

  async function call(body: unknown, secret?: string, extraEnv: Record<string, unknown> = {}) {
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubGlobal('fetch', trace)
    const app = new Hono()
    app.route('/plugin_state/prewarm', prewarmRoute)
    return app.request('https://plugin.na.capgo.app/plugin_state/prewarm', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(secret ? { apisecret: secret } : {}) },
      body: JSON.stringify(body),
    }, extraEnv)
  }

  it('requires the API secret', async () => {
    trace.mockClear()
    expect((await call({ app_ids: [APP_ID] })).status).toBe(401)
    expect((await call({ app_ids: [APP_ID] }, 'wrong')).status).toBe(401)
    expect(trace).not.toHaveBeenCalled()
  })

  it('rejects an empty, oversized or invalid app list, and a null body', async () => {
    for (const app_ids of [[], 'com.example.app', ['not an app id'], Array.from({ length: 11 }, (_, i) => `com.example.app${i}`)])
      expect((await call({ app_ids }, 'prewarm-secret')).status).toBe(400)
    expect((await call(null, 'prewarm-secret')).status).toBe(400)
  })

  it('finishes inside its budget and reports the apps it could not start', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    memoryCache()
    // Each pointer answers after 1.9 s; the KV value never does.
    const env = {
      PLUGIN_STATE: { get: vi.fn(() => new Promise<never>(() => {})) },
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => {
        await new Promise(resolve => setTimeout(resolve, 1900))
        return { json: async () => ({ f: 1, generation: '1', kvKey: await pluginStateImmutableKey(key, '1') }) }
      }) },
    }
    const startedAt = Date.now()
    const appIds = Array.from({ length: 10 }, (_, i) => `com.example.slow${i}`)
    let settled = false
    const response = call({ app_ids: appIds }, 'prewarm-secret', env).finally(() => { settled = true })
    // crypto.subtle settles on the real event loop: let it run between fake-clock steps.
    for (let step = 0; step < 100 && !settled; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    const body = await (await response).json() as { results: { app_id: string, skipped?: string, error?: string }[] }
    expect(Date.now() - startedAt).toBeLessThanOrEqual(6100)
    // Waves of four. The first wave's KV reads never answer, so they keep their
    // connection slots (as a hung binding call keeps its connection): the second
    // wave times out or never gets a slot before the work window closes, and the
    // last two apps never start.
    expect(body.results.slice(0, 4).every(result => result.error?.includes('timed out'))).toBe(true)
    expect(body.results.slice(4, 8).every(result => /timed out|budget exhausted/.test(result.error ?? ''))).toBe(true)
    expect(body.results.slice(8)).toEqual([
      { app_id: 'com.example.slow8', revision: null, cached: 0, skipped: 'budget' },
      { app_id: 'com.example.slow9', revision: null, cached: 0, skipped: 'budget' },
    ])
  })

  it('loads at most two manifests at once across every app of a call', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    memoryCache()
    const { env, publish } = providers()
    const appIds = Array.from({ length: 4 }, (_, i) => `com.example.manifests${i}`)
    let bundleId = 1000
    for (const appId of appIds) {
      const rows = Array.from({ length: 8 }, (_, i) => channelRow(i + 1, { id: ++bundleId, name: `1.${i}.0` }))
      const ids = rows.map(row => row.version.id)
      await publish(await pluginStateAppKey(appId), '1', { ...appDoc(rows, ids), app_id: appId })
      for (const row of rows) {
        await publish(await pluginStateVersionKey(appId, row.version.name), '1', { id: row.version.id, owner_org: OWNER, deleted: false })
        await publish(pluginStateManifestKey(row.version.id), '1', { f: 1, built_at: 1, version_id: row.version.id, app_id: appId, deleted: false, entries: [], sizes: [] })
      }
    }
    // Track manifest KV reads in flight (their immutable keys carry the manifest logical key).
    const manifestKeys = new Set<string>()
    for (let id = 1001; id <= bundleId; id++)
      manifestKeys.add(await pluginStateImmutableKey(pluginStateManifestKey(id), '1'))
    const get = env.PLUGIN_STATE.get.getMockImplementation()!
    let open = 0
    let maxOpen = 0
    env.PLUGIN_STATE.get.mockImplementation(async (key: string) => {
      if (!manifestKeys.has(key))
        return get(key)
      open++
      maxOpen = Math.max(maxOpen, open)
      await new Promise(resolve => setTimeout(resolve, 2))
      open--
      return get(key)
    })
    const response = await call({ app_ids: appIds }, 'prewarm-secret', env)
    const body = await response.json() as { results: { cached: number, error?: string }[] }
    expect(body.results.every(result => !result.error)).toBe(true)
    // 1 app document + 8 bundle names + 8 manifests per app.
    expect(body.results.map(result => result.cached)).toEqual([17, 17, 17, 17])
    expect(maxOpen).toBe(2)
  })

  it('keeps R2, KV and cache operations of a call within five connections, timing each once admitted', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache } = memoryCache()
    const { env, publish } = providers()
    const appIds = Array.from({ length: 4 }, (_, i) => `com.example.connections${i}`)
    let bundleId = 2000
    for (const appId of appIds) {
      const rows = Array.from({ length: 8 }, (_, i) => channelRow(i + 1, { id: ++bundleId, name: `3.${i}.0` }))
      await publish(await pluginStateAppKey(appId), '1', { ...appDoc(rows, rows.map(row => row.version.id)), app_id: appId })
      for (const row of rows) {
        await publish(await pluginStateVersionKey(appId, row.version.name), '1', { id: row.version.id, owner_org: OWNER, deleted: false })
        await publish(pluginStateManifestKey(row.version.id), '1', { f: 1, built_at: 1, version_id: row.version.id, app_id: appId, deleted: false, entries: [], sizes: [] })
      }
    }
    // Every binding call counts as one open connection while it runs.
    let open = 0
    let maxOpen = 0
    const track = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => async (...args: A) => {
      open++
      maxOpen = Math.max(maxOpen, open)
      try {
        // A macrotask hop keeps calls overlapping, without real milliseconds.
        await new Promise(resolve => setImmediate(resolve))
        return await fn(...args)
      }
      finally {
        open--
      }
    }
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(track(env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!))
    env.PLUGIN_STATE.get.mockImplementation(track(env.PLUGIN_STATE.get.getMockImplementation()!))
    cache.match.mockImplementation(track(cache.match.getMockImplementation()!))
    cache.put.mockImplementation(track(cache.put.getMockImplementation()!))
    const response = await call({ app_ids: appIds }, 'prewarm-secret', env)
    const body = await response.json() as { results: { cached: number, error?: string }[] }
    expect(body.results.map(result => result.error ?? null)).toEqual([null, null, null, null])
    expect(body.results.map(result => result.cached)).toEqual([17, 17, 17, 17])
    expect(maxOpen).toBeLessThanOrEqual(5)
  })

  it('keeps a manifest slot until a timed-out manifest write settles', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { cache } = memoryCache()
    const { env, publish } = providers()
    const appId = 'com.example.slow-manifests'
    const rows = Array.from({ length: 6 }, (_, i) => channelRow(i + 1, { id: 3001 + i, name: `4.${i}.0` }))
    await publish(await pluginStateAppKey(appId), '1', { ...appDoc(rows, rows.map(row => row.version.id)), app_id: appId })
    for (const row of rows) {
      await publish(await pluginStateVersionKey(appId, row.version.name), '1', { id: row.version.id, owner_org: OWNER, deleted: false })
      await publish(pluginStateManifestKey(row.version.id), '1', { f: 1, built_at: 1, version_id: row.version.id, app_id: appId, deleted: false, entries: [], sizes: [] })
    }
    // Manifest writes take 800 ms, past the prewarm's 500 ms write timeout.
    const put = cache.put.getMockImplementation()!
    let open = 0
    let maxOpen = 0
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (!request.url.includes('.plugin-state-manifest-'))
        return put(request, response)
      open++
      maxOpen = Math.max(maxOpen, open)
      try {
        await new Promise(resolve => setTimeout(resolve, 800))
        return await put(request, response)
      }
      finally {
        open--
      }
    })
    const response = call({ app_ids: [appId] }, 'prewarm-secret', env)
    for (let step = 0; step < 80; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    const body = await (await response).json() as { results: { error?: string }[] }
    expect(body.results[0].error).toContain('cache write timed out')
    // A timed-out write keeps its payload in memory, so it keeps its slot too.
    expect(maxOpen).toBeLessThanOrEqual(2)
  })

  it('starts a read timer once the read is admitted, not while it queues for a connection', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    memoryCache()
    const { env, publish } = providers()
    const rows = Array.from({ length: 6 }, (_, i) => channelRow(i + 1, { id: 4001 + i, name: `5.${i}.0` }))
    await publish(await pluginStateAppKey(APP_ID), '1', appDoc(rows, []))
    const versionKeys: string[] = []
    for (const row of rows) {
      const key = await pluginStateVersionKey(APP_ID, row.version.name)
      versionKeys.push(key)
      await publish(key, '1', { id: row.version.id, owner_org: OWNER, deleted: false })
    }
    // The first five bundle-name pointer reads hold all five connections for
    // 1.9 s; the sixth then takes 300 ms once admitted: 2.2 s after it was
    // requested, past the 2 s read timeout if that timer had run while queued.
    const get = env.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
    const firstRead = new Set<string>()
    env.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
      const index = versionKeys.indexOf(key)
      if (index >= 0 && !firstRead.has(key)) {
        firstRead.add(key)
        await new Promise(resolve => setTimeout(resolve, index < 5 ? 1900 : 300))
      }
      return get(key)
    })
    const pending = onRegionalHost(env, c => prewarmPluginStateApp(c, APP_ID, Date.now() + 6000))
    for (let step = 0; step < 60; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    // App document plus all six bundle names, none timed out.
    expect(await pending).toEqual({ app_id: APP_ID, revision: '1', cached: 7, error: undefined })
  })

  it('warms each listed app and reports the data center it ran in', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { env, publish } = providers()
    memoryCache()
    await publishApp(publish)
    const response = await call({ app_ids: [APP_ID, APP_ID, 'com.example.other'] }, 'prewarm-secret', env)
    expect(response.status).toBe(200)
    // colo is where the call entered Cloudflare (none in tests), ran_in where it ran.
    expect(await response.json()).toEqual({
      status: 'ok',
      colo: null,
      ran_in: 'CMH',
      results: [
        { app_id: APP_ID, revision: '5', cached: 4 },
        { app_id: 'com.example.other', revision: null, cached: 1, skipped: 'unpublished' },
      ],
    })
  })
})

describe('plugin state prewarm fan-out (API worker)', () => {
  function context() {
    const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
    return { env: {}, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-prewarm', set: () => {}, executionCtx: undefined } as any
  }

  it('only targets production regions in production, unless targets are configured', () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-local')
    expect(pluginStatePrewarmTargets(context())).toEqual([])
    vi.stubEnv('ENV_NAME', 'capgo_api-preprod')
    expect(pluginStatePrewarmTargets(context())).toEqual([])
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    expect(pluginStatePrewarmTargets(context())).toEqual(PLUGIN_REGIONS)
    vi.stubEnv('ENV_NAME', 'capgo_api-local')
    vi.stubEnv('PLUGIN_REGION_TARGETS', JSON.stringify([{ name: 'local', envName: 'capgo_plugin-local', url: 'http://localhost:8788/ok' }]))
    expect(pluginStatePrewarmTargets(context()).map(region => region.url)).toEqual(['http://localhost:8788/ok'])
  })

  it('holds at most one slot per stalled region across overlapping runs of one invocation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    stubFakeAbortSignalTimeout()
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { env: euEnv, publish } = providers()
      const stalledOrigin = new URL(PLUGIN_REGIONS[0]!.url).origin
      const stalledRegion = PLUGIN_REGIONS[0]!.name
      const runs = [0, 1, 2]
      for (const run of runs) {
        for (let i = 0; i < PREWARM_MAX_APPS * 3; i++) {
          const app_id = `com.example.ov${run}.${i}`
          await publish(await pluginStateAppKey(app_id), '1', { ...appDoc([], []), app_id })
        }
      }
      let stalled = 0
      let maxStalled = 0
      const healthyCalls: unknown[] = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (new URL(String(url)).origin === stalledOrigin) {
          maxStalled = Math.max(maxStalled, ++stalled)
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              stalled--
              reject(new Error('The operation was aborted due to timeout'))
            }, { once: true })
          })
        }
        const decoded = await readPrewarmRequestBody(new Request(String(url), init)) as { push?: Array<{ app_id: string }> }
        const reqApps = (decoded.push ?? []).map(app => app.app_id)
        await new Promise<void>(resolve => { queueMicrotask(() => queueMicrotask(() => resolve())) })
        healthyCalls.push(reqApps)
        return new Response(JSON.stringify({
          colo: 'CMH',
          results: reqApps.map(app_id => ({ app_id, revision: '1', cached: 4 })),
        }), { status: 200, headers: { 'content-type': 'application/json', 'cf-placement': 'remote-CMH' } })
      }))
      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const drain = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-overlap', set: () => {}, executionCtx: undefined } as any
      const appSets = runs.map(run => Array.from({ length: PREWARM_MAX_APPS * 3 }, (_, i) => `com.example.ov${run}.${i}`))
      const expectedHealthyCalls = (PLUGIN_REGIONS.length - 1) * 3 * runs.length
      const pending = Promise.all(appSets.map(ids => prewarmPluginStateRegions(drain, ids)))
      try {
        await vi.waitFor(() => {
          expect(healthyCalls).toHaveLength(expectedHealthyCalls)
          expect(maxStalled).toBe(1)
        }, { timeout: 5_000, interval: 10 })
        await vi.advanceTimersByTimeAsync(PREWARM_CALL_TIMEOUT_MS * 2 + 4_100)
        const flat = (await pending).flat()
        expect(flat.filter(result => result.region !== stalledRegion && result.status === 200)).toHaveLength(expectedHealthyCalls)
      }
      finally {
        await vi.advanceTimersByTimeAsync(PREWARM_CALL_TIMEOUT_MS * 2 + 4_100)
        await pending.catch(() => undefined)
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('posts batches of at most 10 app ids to each regional hostname, three connections at a time', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('PLUGIN_STATE_KV', '')
    let open = 0
    let maxOpen = 0
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      open++
      maxOpen = Math.max(maxOpen, open)
      await new Promise(resolve => setTimeout(resolve, 1))
      open--
      const appIds = JSON.parse(String(init.body)).app_ids as string[]
      if (url.includes('plugin.jp.'))
        return new Response('{}', { status: 503 })
      return Response.json({ results: appIds.map(app_id => ({ app_id, revision: '1', cached: 1 })) }, { headers: { 'cf-placement': `remote-${new URL(url).hostname.split('.')[1]}` } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const appIds = Array.from({ length: 25 }, (_, index) => `com.example.app${index}`)
    const results = await prewarmPluginStateRegions(context(), [...appIds, appIds[0]])

    expect(fetchMock).toHaveBeenCalledTimes(PLUGIN_REGIONS.length * 3)
    // Half of the six per-invocation connections: the drain keeps the rest.
    expect(maxOpen).toBe(3)
    const urls = new Set(fetchMock.mock.calls.map(([url]) => url))
    expect([...urls].sort()).toEqual(PLUGIN_REGIONS.map(region => `${new URL(region.url).origin}/plugin_state/prewarm`).sort())
    const sentByHost = new Map<string, string[]>()
    for (const [url, init] of fetchMock.mock.calls) {
      expect(new Headers(init.headers).get('apisecret')).toBe('prewarm-secret')
      expect(init.redirect).toBe('manual')
      const batch = JSON.parse(String(init.body)).app_ids as string[]
      expect(batch.length).toBeLessThanOrEqual(10)
      const host = new URL(url).hostname
      sentByHost.set(host, [...(sentByHost.get(host) ?? []), ...batch])
    }
    // Every region receives each app exactly once.
    expect(sentByHost.size).toBe(PLUGIN_REGIONS.length)
    for (const ids of sentByHost.values())
      expect([...ids].sort()).toEqual([...appIds].sort())
    // One entry per batch and region, regions in configured order within each batch.
    expect(results.map(region => region.region)).toEqual([0, 1, 2].flatMap(() => PLUGIN_REGIONS.map(region => region.name)))
    expect(results.filter(region => region.region === 'jp')).toHaveLength(3)
    expect(results.filter(region => region.region === 'jp').every(region => region.error === 'http_error' && region.status === 503)).toBe(true)
    expect(results.find(region => region.region === 'na')).toMatchObject({ status: 200, placement: 'remote-na', error: null })
  })

  it('treats only remote- placements as pinned, in the log as in the API', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    expect(isPinnedPlacement('remote-CMH')).toBe(true)
    expect(isPinnedPlacement('local-LHR')).toBe(false)
    expect(isPinnedPlacement(null)).toBe(false)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json({ placement: null, results: [{ app_id: APP_ID, revision: '1', cached: 1 }] }, {
      headers: { 'cf-placement': url.includes('plugin.jp.') ? 'local-LHR' : 'remote-XXX' },
    })))
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    await vi.waitFor(() => expect(log.mock.calls.flat()).toContain('plugin state prewarmed'))
    const call = log.mock.calls.find(args => args.includes('plugin state prewarmed'))!
    expect(call[call.indexOf('unplaced') + 1]).toEqual(['jp'])
  })

  it('takes the data center from the cf-placement response header Cloudflare adds to placed workers', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const placed = !url.includes('plugin.jp.')
      return Response.json({ placement: null, results: [] }, { headers: placed ? { 'cf-placement': 'remote-CMH' } : {} })
    }))
    const results = await prewarmPluginStateRegions(context(), [APP_ID])
    expect(results.find(region => region.region === 'na')?.placement).toBe('remote-CMH')
    expect(results.find(region => region.region === 'jp')?.placement).toBeNull()
  })

  it('falls back to the data center the regional worker measured when Cloudflare sends no cf-placement', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    const answers: Record<string, { body: Record<string, unknown>, header?: string }> = {
      // Moved from where the call entered (LHR) to Tokyo: pinned.
      jp: { body: { colo: 'LHR', ran_in: 'NRT' } },
      // Ran where it entered: not pinned.
      eu: { body: { colo: 'LHR', ran_in: 'LHR' } },
      // The trace failed: unknown.
      hk: { body: { colo: 'LHR', ran_in: null } },
      // Not a data center code: ignored.
      me: { body: { colo: 'LHR', ran_in: 'nope' } },
      // Cloudflare's header wins over the measurement.
      na: { body: { colo: 'LHR', ran_in: 'LHR' }, header: 'remote-CMH' },
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const answer = answers[new URL(url).hostname.split('.')[1]!] ?? { body: {} }
      return Response.json({ ...answer.body, results: [] }, { headers: answer.header ? { 'cf-placement': answer.header } : {} })
    }))
    const results = await prewarmPluginStateRegions(context(), [APP_ID])
    const placement = (name: string) => results.find(region => region.region === name)?.placement
    expect(placement('jp')).toBe('remote-NRT')
    expect(isPinnedPlacement(placement('jp')!)).toBe(true)
    expect(placement('eu')).toBe('local-LHR')
    expect(placement('hk')).toBeNull()
    expect(placement('me')).toBeNull()
    expect(placement('na')).toBe('remote-CMH')
    expect(measuredPlacement(null, 'NRT')).toBeNull()
  })

  it('shares three connections across overlapping prewarm runs of one invocation', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    let open = 0
    let maxOpen = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      open++
      maxOpen = Math.max(maxOpen, open)
      await new Promise(resolve => setTimeout(resolve, 2))
      open--
      return Response.json({ placement: null, results: [] })
    }))
    // Two purge batches of one drain (one invocation), prewarmed at the same time.
    const drain = context()
    await Promise.all([prewarmPluginStateRegions(drain, ['com.example.a']), prewarmPluginStateRegions(drain, ['com.example.b'])])
    expect(maxOpen).toBe(3)
  })

  it('keeps slots per invocation, so one stuck invocation cannot stall another', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    // Invocation A's calls never answer (as if it was cancelled mid-flight).
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      if (JSON.parse(String(init.body)).app_ids[0] === 'com.example.stuck')
        return new Promise<never>(() => {})
      return Response.json({ placement: null, results: [] })
    }))
    void prewarmPluginStateRegions(context(), ['com.example.stuck'])
    const other = await prewarmPluginStateRegions(context(), ['com.example.free'])
    expect(other).toHaveLength(PLUGIN_REGIONS.length)
    expect(other.every(region => region.status === 200)).toBe(true)
  })

  it('reports calls it could not start inside the total budget instead of sending them late', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    // Every call takes 7 s: two rounds of three fit before the 12 s last start.
    const fetchMock = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 7000))
      return Response.json({ placement: null, results: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const appIds = Array.from({ length: 20 }, (_, index) => `com.example.app${index}`)
    const pending = prewarmPluginStateRegions(context(), appIds)
    await vi.advanceTimersByTimeAsync(30_000)
    const results = await pending
    expect(results).toHaveLength(PLUGIN_REGIONS.length * 2)
    expect(fetchMock).toHaveBeenCalledTimes(6)
    expect(results.filter(region => region.error === 'budget_exhausted')).toHaveLength(PLUGIN_REGIONS.length * 2 - 6)
  })

  it('calls nothing without targets, and fails loudly without the API secret', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('ENV_NAME', 'capgo_api-local')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    expect(await prewarmPluginStateRegions(context(), [APP_ID])).toEqual([])
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', '')
    await expect(prewarmPluginStateRegions(context(), [APP_ID])).rejects.toBeInstanceOf(PrewarmNotConfigured)
    expect(fetchMock).not.toHaveBeenCalled()
    // The background run logs it instead of reporting zero regions.
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    await vi.waitFor(() => expect(error.mock.calls.flat().join(' ')).toContain('plugin state prewarm failed'))
  })

  it('reports requested apps missing from a 2xx answer, and logs failed calls with their status', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('plugin.jp.'))
        return new Response('{}', { status: 401 })
      return Response.json({ placement: null, results: [{ app_id: 'com.example.one', revision: '1', cached: 1 }] })
    }))
    const results = await prewarmPluginStateRegions(context(), ['com.example.one', 'com.example.two'])
    expect(results.find(region => region.region === 'na')?.results).toEqual([
      { app_id: 'com.example.one', revision: '1', cached: 1 },
      { app_id: 'com.example.two', revision: null, cached: 0, error: 'missing_result' },
    ])
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    schedulePluginStatePrewarm(context(), ['com.example.one', 'com.example.two'], 0)
    await vi.waitFor(() => expect(log.mock.calls.flat()).toContain('plugin state prewarmed'))
    const call = log.mock.calls.find(args => args.includes('plugin state prewarmed'))!
    const failed = call[call.indexOf('failed') + 1] as string[]
    expect(failed).toContain('jp:http_error:401')
    expect(failed).toContain('na:com.example.two:missing_result')
    // Answered 2xx without cf-placement: listed, not counted as failed.
    const unplaced = call[call.indexOf('unplaced') + 1] as string[]
    expect(unplaced).toContain('na')
    expect(unplaced).not.toContain('jp')
  })

  it('prewarms the plugin_state apps of a successful purge batch after the purge', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-local')
    vi.stubEnv('PLUGIN_REGION_TARGETS', JSON.stringify([{ name: 'local', envName: 'capgo_plugin-local', url: 'http://localhost:8788/ok' }]))
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    vi.stubEnv('CF_CACHE_PURGE_ZONE_IDS', 'zone-a')
    const order: string[] = []
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('/plugin_state/prewarm')) {
        order.push(`prewarm:${JSON.parse(String(init.body)).app_ids.join(',')}`)
        return Response.json({ placement: null, results: [] })
      }
      order.push('purge')
      return Response.json({ success: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const claims: unknown[] = [{
      status: 'ok',
      lease_token: 'lease-1',
      apps: [
        { app_id: 'com.example.snapshot', scope: 'plugin_state', initial: true },
        { app_id: 'com.example.snippet-only', scope: 'plugin_state_snippet', initial: false },
        { app_id: 'com.example.db', scope: 'app', initial: true },
      ],
      has_more: false,
    }]
    const rpc = vi.fn(async (fn: string) => ({ data: fn === 'claim_updates_cache_purge' ? claims.shift() ?? { status: 'empty' } : null, error: null }))

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await drainUpdatesCachePurge(context(), rpc)
    // The prewarm waits one second after the purge: advance it instead of sleeping.
    await vi.advanceTimersByTimeAsync(1100)
    await vi.waitFor(() => expect(order).toContain('prewarm:com.example.snapshot'))
    expect(order.indexOf('purge')).toBeLessThan(order.indexOf('prewarm:com.example.snapshot'))
    expect(order.filter(entry => entry.startsWith('prewarm'))).toEqual(['prewarm:com.example.snapshot'])
  })

  it('does not prewarm after a failed purge', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    vi.stubEnv('CF_CACHE_PURGE_ZONE_IDS', 'zone-a')
    const fetchMock = vi.fn(async (_url: string) => new Response('{}', { status: 500 }))
    vi.stubGlobal('fetch', fetchMock)
    const claims: unknown[] = [{ status: 'ok', lease_token: 'lease-1', apps: [{ app_id: 'com.example.snapshot', scope: 'plugin_state', initial: true }], has_more: false }]
    const rpc = vi.fn(async (fn: string) => ({ data: fn === 'claim_updates_cache_purge' ? claims.shift() ?? { status: 'empty' } : null, error: null }))
    await drainUpdatesCachePurge(context(), rpc)
    // Past the post-purge delay: a scheduled prewarm would have been sent by now.
    await vi.advanceTimersByTimeAsync(5000)
    expect(fetchMock).toHaveBeenCalled()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/plugin_state/prewarm'))).toBe(false)
  })

  it('skips the prewarm on malformed targets without failing the purge drain', async () => {
    vi.stubEnv('PLUGIN_REGION_TARGETS', 'not json')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(pluginStatePrewarmTargets(context())).toEqual([])
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    vi.stubEnv('CF_CACHE_PURGE_ZONE_IDS', 'zone-a')
    const fetchMock = vi.fn(async (_url: string) => Response.json({ success: true }))
    vi.stubGlobal('fetch', fetchMock)
    const claims: unknown[] = [
      { status: 'ok', lease_token: 'lease-1', apps: [{ app_id: 'com.example.a', scope: 'plugin_state', initial: true }], has_more: true },
      { status: 'ok', lease_token: 'lease-2', apps: [{ app_id: 'com.example.b', scope: 'plugin_state', initial: true }], has_more: false },
    ]
    const rpc = vi.fn(async (fn: string) => ({ data: fn === 'claim_updates_cache_purge' ? claims.shift() ?? { status: 'empty' } : null, error: null }))
    await expect(drainUpdatesCachePurge(context(), rpc)).resolves.toEqual({ purgedApps: 2, purgedAppIds: ['com.example.a', 'com.example.b'] })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/plugin_state/prewarm'))).toBe(false)
  })

  it('logs app-level failures of region calls that answered', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json({
      placement: null,
      results: url.includes('plugin.na.')
        ? [{ app_id: APP_ID, revision: null, cached: 0, error: 'published value timed out' }]
        : [{ app_id: APP_ID, revision: '1', cached: 1 }],
    })))
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    await vi.waitFor(() => expect(log.mock.calls.flat()).toContain('plugin state prewarmed'))
    const call = log.mock.calls.find(args => args.includes('plugin state prewarmed'))!
    const entry: Record<string, unknown> = {}
    for (let i = 0; i + 1 < call.length; i += 2)
      entry[String(call[i])] = call[i + 1]
    expect(entry).toMatchObject({ failed: [`na:${APP_ID}:published value timed out`], failed_count: 1, cached: PLUGIN_REGIONS.length - 1 })
  })

  it('waits for the purge to propagate before refilling', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const fetchMock = vi.fn(async () => Response.json({ placement: null, results: [] }))
    vi.stubGlobal('fetch', fetchMock)
    schedulePluginStatePrewarm(context(), [APP_ID], 1000)
    await vi.advanceTimersByTimeAsync(999)
    expect(fetchMock).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(PLUGIN_REGIONS.length)
  })
})

describe('plugin state prewarm forwarding (purge drain without regions)', () => {
  const FORWARD_URL = 'https://api.capgo.app/triggers/updates_cache_purge/prewarm'

  function context() {
    const raw = new Request('https://project.supabase.co/functions/v1/triggers/updates_cache_purge', { method: 'POST' })
    return { env: {}, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-forward', set: () => {}, executionCtx: undefined } as any
  }

  /** The Supabase function: no ENV_NAME, a Cloudflare API URL, the shared API secret. */
  function supabaseFunctionEnv() {
    vi.stubEnv('ENV_NAME', '')
    vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app/')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
  }

  it('hands the apps of a runtime without regions to the API worker, once and without redirects', async () => {
    supabaseFunctionEnv()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetchMock)
    expect(pluginStatePrewarmTargets(context())).toEqual([])
    expect(pluginStatePrewarmForwardUrl(context())).toBe(FORWARD_URL)

    schedulePluginStatePrewarm(context(), [APP_ID, 'com.example.two', APP_ID], 0)
    await vi.waitFor(() => expect(log.mock.calls.flat()).toContain('plugin state prewarm forwarded'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(FORWARD_URL)
    expect(new Headers(init.headers).get('apisecret')).toBe('prewarm-secret')
    expect(init.redirect).toBe('manual')
    expect(JSON.parse(String(init.body))).toEqual({ app_ids: [APP_ID, 'com.example.two'] })
  })

  it('logs a refused forward with its status, and does not forward without the API secret', async () => {
    supabaseFunctionEnv()
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }))
    vi.stubGlobal('fetch', fetchMock)
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    await vi.waitFor(() => expect(error.mock.calls.flat().join(' ')).toContain('plugin state prewarm forward failed'))
    expect(error.mock.calls.flat()).toContain(401)

    error.mockClear()
    fetchMock.mockClear()
    vi.stubEnv('API_SECRET', '')
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    await vi.waitFor(() => expect(error.mock.calls.flat().join(' ')).toContain('API_SECRET is not set'))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('never forwards from a Cloudflare worker, with explicit targets, from the forwarded route, or without a URL', async () => {
    supabaseFunctionEnv()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fetchMock = vi.fn(async () => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetchMock)

    // A Cloudflare worker without regions (preprod API): its ENV_NAME decides.
    runtime.key = 'workerd'
    expect(pluginStatePrewarmForwardUrl(context())).toBeNull()
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    runtime.key = null

    // The forwarded route itself.
    schedulePluginStatePrewarm(context(), [APP_ID], 0, false)

    // Explicitly configured targets, even invalid ones, disable the prewarm.
    vi.stubEnv('PLUGIN_REGION_TARGETS', 'not json')
    expect(pluginStatePrewarmForwardUrl(context())).toBeNull()
    schedulePluginStatePrewarm(context(), [APP_ID], 0)
    vi.unstubAllEnvs()
    delete process.env.PLUGIN_REGION_TARGETS

    supabaseFunctionEnv()
    vi.stubEnv('CLOUDFLARE_FUNCTION_URL', '')
    expect(pluginStatePrewarmForwardUrl(context())).toBeNull()
    schedulePluginStatePrewarm(context(), [APP_ID], 0)

    await new Promise(resolve => setTimeout(resolve, 0))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards only the plugin_state apps of a purge the Supabase function drained', async () => {
    supabaseFunctionEnv()
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    vi.stubEnv('CF_CACHE_PURGE_ZONE_IDS', 'zone-a')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const order: string[] = []
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url === FORWARD_URL) {
        order.push(`forward:${JSON.parse(String(init.body)).app_ids.join(',')}`)
        return Response.json({ status: 'ok' })
      }
      order.push(url.includes('/plugin_state/prewarm') ? 'regional' : 'purge')
      return Response.json({ success: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    const claims: unknown[] = [{
      status: 'ok',
      lease_token: 'lease-1',
      apps: [
        { app_id: 'com.example.snapshot', scope: 'plugin_state', initial: true },
        { app_id: 'com.example.snippet-only', scope: 'plugin_state_snippet', initial: false },
        { app_id: 'com.example.db', scope: 'app', initial: true },
      ],
      has_more: false,
    }]
    const rpc = vi.fn(async (fn: string) => ({ data: fn === 'claim_updates_cache_purge' ? claims.shift() ?? { status: 'empty' } : null, error: null }))

    await drainUpdatesCachePurge(context(), rpc)
    await vi.waitFor(() => expect(order).toContain('forward:com.example.snapshot'))
    // Purge first, then one forward; this runtime calls no region itself.
    expect(order).toEqual(['purge', 'forward:com.example.snapshot'])
  })

  describe('forwarded prewarm route (API worker)', () => {
    async function call(body: unknown, secret?: string) {
      const app = new Hono()
      app.route('/triggers/updates_cache_purge', purgeTrigger)
      return app.request(FORWARD_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(secret ? { apisecret: secret } : {}) },
        body: JSON.stringify(body),
      })
    }

    it('prewarms every region of this worker after the purge delay, without forwarding again', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
      // Set in the shared env file: it must not send the prewarm back out.
      vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ placement: null, results: [] }))
      vi.stubGlobal('fetch', fetchMock)

      const response = await call({ app_ids: [APP_ID, APP_ID, 'com.example.two'] }, 'prewarm-secret')
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'ok', apps: 2, regions: PLUGIN_REGIONS.length })
      await vi.advanceTimersByTimeAsync(999)
      expect(fetchMock).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(PLUGIN_REGIONS.length))
      expect(fetchMock.mock.calls.every(([url]) => String(url).endsWith('/plugin_state/prewarm'))).toBe(true)
      expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)).app_ids)).toEqual(PLUGIN_REGIONS.map(() => [APP_ID, 'com.example.two']))
    })

    it('accepts a mixed batch when one app id exceeds the analytics index limit', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
      vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const fetchMock = vi.fn(async () => Response.json({ placement: null, results: [] }))
      vi.stubGlobal('fetch', fetchMock)

      const legacyLong = oversizeReverseDomainAppId()
      const response = await call({ app_ids: [legacyLong, APP_ID] }, 'prewarm-secret')
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'ok', apps: 2 })
    })

    it('drops non-format app ids from a mixed batch instead of rejecting the request', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
      vi.stubEnv('CLOUDFLARE_FUNCTION_URL', 'https://api.capgo.app')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const fetchMock = vi.fn(async () => Response.json({ placement: null, results: [] }))
      vi.stubGlobal('fetch', fetchMock)

      const response = await call({ app_ids: ['not-an-app-id', APP_ID] }, 'prewarm-secret')
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ apps: 1 })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(fetchMock).toHaveBeenCalled()
    })

    it('requires the API secret and 1 to 100 valid app ids', async () => {
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)
      expect((await call({ app_ids: [APP_ID] })).status).toBe(400)
      expect((await call({ app_ids: [APP_ID] }, 'wrong')).status).toBe(400)
      for (const app_ids of [[], APP_ID, ['not an app id'], Array.from({ length: 101 }, (_, i) => `com.example.app${i}`)])
        expect((await call({ app_ids }, 'prewarm-secret')).status).toBe(400)
      expect((await call(null, 'prewarm-secret')).status).toBe(400)
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })
})

describe('plugin state push prewarm (regional receiver & EU sender)', () => {
  async function pushedFixture(appId = APP_ID, generation = '5'): Promise<PushedPluginStateApp> {
    const appKey = await pluginStateAppKey(appId)
    const ver1Key = await pluginStateVersionKey(appId, '1.0.0')
    const manKey = pluginStateManifestKey(11)
    const appKvKey = await pluginStateImmutableKey(appKey, generation)
    const verKvKey = await pluginStateImmutableKey(ver1Key, generation)
    const manKvKey = await pluginStateImmutableKey(manKey, generation)
    return {
      app_id: appId,
      revision: generation,
      entries: [
        {
          kind: 'app',
          params: { app_id: appId },
          logicalKey: appKey,
          pointer: { f: 1, generation, kvKey: appKvKey },
          revision: generation,
          value: { ...appDoc([channelRow(1, { id: 11, name: '1.0.0' })], [11]), app_id: appId, built_at: Number(generation) },
        },
        {
          kind: 'version',
          params: { app_id: appId, name: '1.0.0' },
          logicalKey: ver1Key,
          pointer: { f: 1, generation, kvKey: verKvKey },
          revision: generation,
          value: { id: 11, owner_org: OWNER, deleted: false },
        },
        {
          kind: 'manifest',
          params: { app_id: appId, version_id: '11' },
          logicalKey: manKey,
          pointer: { f: 1, generation, kvKey: manKvKey },
          revision: generation,
          value: { f: 1, built_at: Number(generation), version_id: 11, app_id: appId, deleted: false, entries: [], sizes: [] },
        },
      ],
    }
  }

  async function callPrewarmRoute(
    body: BodyInit | null,
    options: { secret?: string, headers?: Record<string, string>, env?: Record<string, unknown> } = {},
  ) {
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fl=1\nh=cloudflare.com\ncolo=CMH\nloc=US\n')))
    const app = new Hono()
    app.route('/plugin_state/prewarm', prewarmRoute)
    return app.request('https://plugin.na.capgo.app/plugin_state/prewarm', {
      method: 'POST',
      headers: {
        ...(options.secret ? { apisecret: options.secret } : {}),
        ...options.headers,
      },
      body,
    }, options.env ?? {})
  }

  it('writes pushed docs and pointers into caches.default without reading KV, and reconciles post-write against pointers', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache, entries } = memoryCache()
    const pushed = await pushedFixture()
    const pointersByKey = new Map(pushed.entries.map(entry => [entry.logicalKey, entry.pointer]))
    const events: string[] = []
    const basePut = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      events.push(`put:${request.url}`)
      return basePut(request, response)
    })
    const env = {
      PLUGIN_STATE: { get: vi.fn(() => { throw new Error('regional KV must not be read on push') }) },
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => {
        events.push(`r2:${key}`)
        return pointersByKey.has(key) ? { json: async () => pointersByKey.get(key) } : null
      }) },
    }
    const result = await onRegionalHost(env, c => applyPushedPluginStateApp(c, pushed))

    expect(result).toEqual({ app_id: APP_ID, revision: '5', cached: 3, skipped: undefined })
    // 3 documents + 3 pointers written to caches.default; 0 KV reads; R2 consulted only after put (reconciliation).
    expect(cache.put).toHaveBeenCalledTimes(6)
    expect(env.PLUGIN_STATE.get).not.toHaveBeenCalled()
    expect(env.PLUGIN_STATE_POINTERS.get).toHaveBeenCalledTimes(3)
    const appDocKey = await pluginStateAppKey(APP_ID)
    expect(events.indexOf(`put:${APP_URL}`)).toBeGreaterThanOrEqual(0)
    expect(events.indexOf(`r2:${appDocKey}`)).toBeGreaterThan(events.indexOf(`put:${APP_URL}`))
    for (const entry of entries.values()) {
      expect(entry.headers.get('Cache-Tag')).toBe(pluginStateAppCacheTag(APP_ID))
      expect(entry.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
    }

    // Device requests serve completely from warmed caches (0 R2, 0 KV).
    env.PLUGIN_STATE_POINTERS.get.mockClear()
    const session = await onRegionalHost(env, c => startPluginStateRequest(c, APP_ID, 'device-a'))
    expect(session?.doc.built_at).toBe(5)
    expect(await session?.appVersion('1.0.0', false)).toMatchObject({ id: 11 })
    expect(await session?.manifestEntries(11)).toEqual([])
    expect(env.PLUGIN_STATE_POINTERS.get).not.toHaveBeenCalled()

    // Evicting only doc entries still hits the prewarmed pointer cache with 0 R2 GETs.
    for (const url of [...entries.keys()]) {
      if (new URL(url).pathname !== POINTER_CACHE_PATH)
        entries.delete(url)
    }
    resetPluginStateMemory()
    const kvOnlyEnv = {
      PLUGIN_STATE: { get: vi.fn(async (key: string) => {
        if (key === pushed.entries[0].pointer?.kvKey)
          return pushed.entries[0].value
        return null
      }) },
      PLUGIN_STATE_POINTERS: { get: vi.fn(() => { throw new Error('R2 must not be called when pointer cache is warm') }) },
    }
    const pointerHit = await onRegionalHost(kvOnlyEnv, async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      const s = await startPluginStateRequest(c, APP_ID, 'device-a')
      return { builtAt: s?.doc.built_at, metrics }
    })
    expect(pointerHit).toMatchObject({
      builtAt: 5,
      metrics: { r2_pointer_reads: 0, r2_pointer_cache_hits: 1, kv_value_reads: 1 },
    })
  })

  it('enforces the monotonic revision guard before overwriting docs or pointers', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache, entries } = memoryCache()
    const pushed6 = await pushedFixture(APP_ID, '6')
    await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed6))
    cache.put.mockClear()

    // Older (5) and equal (6) revisions are skipped without touching doc or pointer entries.
    const pushed5 = await pushedFixture(APP_ID, '5')
    const olderResult = await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed5))
    const equalResult = await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed6))
    expect(olderResult).toEqual({ app_id: APP_ID, revision: '6', cached: 0, skipped: undefined })
    expect(equalResult).toEqual({ app_id: APP_ID, revision: '6', cached: 0, skipped: undefined })
    expect(cache.put).not.toHaveBeenCalled()
    expect(entries.get(APP_URL)?.headers.get('X-Plugin-State-Revision')).toBe('6')

    // Strictly newer (7) overwrites both docs and pointers.
    const pushed7 = await pushedFixture(APP_ID, '7')
    const newerResult = await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed7))
    expect(newerResult).toEqual({ app_id: APP_ID, revision: '7', cached: 3, skipped: undefined })
    expect(cache.put).toHaveBeenCalledTimes(6)
    expect(entries.get(APP_URL)?.headers.get('X-Plugin-State-Revision')).toBe('7')
    const pointerEntry = await onRegionalHost({}, async (c) => {
      const helper = new CacheHelper(c)
      const req = buildPointerCacheRequest(helper, await pluginStateAppKey(APP_ID), [pluginStateAppCacheTag(APP_ID)])
      return entries.get(req.url)?.body
    })
    expect(JSON.parse(pointerEntry!)).toMatchObject({ p: { generation: '7' } })
  })

  it('handles unpublished pushes and PLUGIN_STATE_KV=off cleanly', async () => {
    memoryCache()
    const appKey = await pluginStateAppKey(APP_ID)
    const unpublished: PushedPluginStateApp = {
      app_id: APP_ID,
      revision: null,
      entries: [{ kind: 'app', params: { app_id: APP_ID }, logicalKey: appKey, pointer: null, revision: null, value: null }],
    }

    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    expect(await onRegionalHost({}, c => applyPushedPluginStateApp(c, unpublished))).toEqual({
      app_id: APP_ID,
      revision: null,
      cached: 0,
      skipped: 'disabled',
    })

    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    expect(await onRegionalHost({}, c => applyPushedPluginStateApp(c, unpublished))).toEqual({
      app_id: APP_ID,
      revision: null,
      cached: 1,
      skipped: 'unpublished',
    })
  })

  it('accepts plain JSON and gzipped { push } payloads on POST /plugin_state/prewarm', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { entries } = memoryCache()
    const pushed = await pushedFixture()
    const pointersByKey = new Map(pushed.entries.map(entry => [entry.logicalKey, entry.pointer]))
    const env = {
      PLUGIN_STATE: { get: vi.fn(() => { throw new Error('KV must not be called') }) },
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => pointersByKey.has(key) ? { json: async () => pointersByKey.get(key) } : null) },
    }

    const plainRes = await callPrewarmRoute(JSON.stringify({ push: [pushed] }), {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json' },
      env,
    })
    expect(plainRes.status).toBe(200)
    expect(await plainRes.json()).toEqual({
      status: 'ok',
      colo: null,
      ran_in: 'CMH',
      results: [{ app_id: APP_ID, revision: '5', cached: 3 }],
    })

    // Upgrade to rev 6 via gzip-compressed { push }.
    const pushed6 = await pushedFixture(APP_ID, '6')
    for (const entry of pushed6.entries)
      pointersByKey.set(entry.logicalKey, entry.pointer)
    const compressed = await gzipBytesBounded(new TextEncoder().encode(JSON.stringify({ push: [pushed6] })))
    const gzipRes = await callPrewarmRoute(compressed as unknown as BodyInit, {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      env,
    })
    expect(gzipRes.status).toBe(200)
    expect(await gzipRes.json()).toEqual({
      status: 'ok',
      colo: null,
      ran_in: 'CMH',
      results: [{ app_id: APP_ID, revision: '6', cached: 3 }],
    })
    expect(entries.get(APP_URL)?.headers.get('X-Plugin-State-Revision')).toBe('6')
  })

  it('accepts legacy long app ids in regional prewarm app_ids', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'off')
    const legacyLong = oversizeReverseDomainAppId()
    const res = await callPrewarmRoute(JSON.stringify({ app_ids: [legacyLong] }), {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(200)
  })

  it('validates { push } payloads, encoding, and byte caps strictly', async () => {
    memoryCache()
    const valid = await pushedFixture()
    const mixedRes = await callPrewarmRoute(JSON.stringify({ push: [valid], app_ids: [APP_ID] }), {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json' },
    })
    expect(mixedRes.status).toBe(400)

    const badPayloads: unknown[] = [
      { push: [] },
      { push: 'not-an-array' },
      { push: [{ ...valid, app_id: 'not an app' }] },
      { push: [valid, valid] },
      { push: [{ ...valid, revision: '0' }] },
      { push: [{ ...valid, entries: [{ ...valid.entries[0], logicalKey: 'ps1:a:com.example.other' }] }] },
      { push: [{ ...valid, entries: [{ ...valid.entries[1], params: { app_id: 'com.example.other', name: '1.0.0' } }] }] },
      { push: [{ ...valid, entries: [{ ...valid.entries[0], pointer: { ...valid.entries[0].pointer!, kvKey: 'ps1:i:wrong' } }] }] },
      { push: [{ ...valid, entries: [{ ...valid.entries[0], revision: '99' }] }] },
    ]
    for (const payload of badPayloads) {
      const res = await callPrewarmRoute(JSON.stringify(payload), {
        secret: 'prewarm-secret',
        headers: { 'content-type': 'application/json' },
      })
      expect(res.status).toBe(400)
      expect(await parsePushedPluginStatePayload((payload as { push?: unknown }).push)).toBeNull()
    }

    const badEncoding = await callPrewarmRoute(JSON.stringify({ app_ids: [APP_ID] }), {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json', 'content-encoding': 'deflate' },
    })
    expect(badEncoding.status).toBe(400)

    const corruptGzip = await callPrewarmRoute(new Uint8Array([1, 2, 3, 4]) as unknown as BodyInit, {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    })
    expect(corruptGzip.status).toBe(400)

    // Decompressed > 12 MiB gzip bomb compressed well under 4 MiB -> 413 payload_too_large.
    const hugeJson = new TextEncoder().encode(JSON.stringify({ app_ids: [APP_ID], pad: 'a'.repeat(MAX_PUSH_PREWARM_BYTES + 1024) }))
    const hugeGzipped = await gzipBytesBounded(hugeJson, MAX_PUSH_PREWARM_COMPRESSED_BYTES)
    expect(hugeGzipped.byteLength).toBeLessThan(MAX_PUSH_PREWARM_COMPRESSED_BYTES)
    const bombRes = await callPrewarmRoute(hugeGzipped as unknown as BodyInit, {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    })
    expect(bombRes.status).toBe(413)

    // Wire > 4 MiB with gzip encoding -> 413 payload_too_large.
    const wireRes = await callPrewarmRoute(new Uint8Array(MAX_PUSH_PREWARM_COMPRESSED_BYTES + 64) as unknown as BodyInit, {
      secret: 'prewarm-secret',
      headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
    })
    expect(wireRes.status).toBe(413)
  })

  it('returns invalid_push_payload for unpaired-surrogate version names and accepts valid Unicode names', async () => {
    memoryCache()
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('fl=1\nh=cloudflare.com\ncolo=CMH\nloc=US\n')))
    const valid = await pushedFixture()
    const loneSurrogate = '\uD800'
    const badPush = [{
      ...valid,
      entries: [{ ...valid.entries[1]!, params: { app_id: APP_ID, name: loneSurrogate } }],
    }]
    expect(await parsePushedPluginStatePayload(badPush)).toBeNull()
    const errorApp = new Hono()
    errorApp.onError(onError('plugin_state_prewarm'))
    errorApp.route('/plugin_state/prewarm', prewarmRoute)
    const badRes = await errorApp.request('https://plugin.na.capgo.app/plugin_state/prewarm', {
      method: 'POST',
      headers: { 'apisecret': 'prewarm-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ push: badPush }),
    })
    expect(badRes.status).toBe(400)
    await expect(badRes.json()).resolves.toMatchObject({ error: 'invalid_push_payload' })

    const unicodeName = '2.0-β'
    const unicodeKey = await pluginStateVersionKey(APP_ID, unicodeName)
    const unicodeKvKey = await pluginStateImmutableKey(unicodeKey, valid.revision!)
    const unicodePush = [{
      ...valid,
      entries: [
        valid.entries[0]!,
        {
          kind: 'version',
          params: { app_id: APP_ID, name: unicodeName },
          logicalKey: unicodeKey,
          pointer: { f: 1, generation: valid.revision!, kvKey: unicodeKvKey },
          revision: valid.revision!,
          value: { id: 11, owner_org: OWNER, deleted: false },
        },
        valid.entries[2]!,
      ],
    }]
    const parsedUnicode = await parsePushedPluginStatePayload(unicodePush)
    expect(parsedUnicode).not.toBeNull()
    expect(parsedUnicode?.[0]?.entries[1]?.params).toEqual({ app_id: APP_ID, name: unicodeName })
    const okRes = await errorApp.request('https://plugin.na.capgo.app/plugin_state/prewarm', {
      method: 'POST',
      headers: { 'apisecret': 'prewarm-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ push: unicodePush }),
    })
    expect(okRes.status).toBe(200)
  })

  it('assembles EU state once, pushes gzipped payload to all regions, and overlaps reads with the purge delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { env: euEnv, publish } = providers()
    await publishApp(publish)
    memoryCache()

    const regionalEnv = {
      PLUGIN_STATE: { get: vi.fn(() => { throw new Error('regional KV must not be read') }) },
      PLUGIN_STATE_POINTERS: { get: vi.fn((key: string) => euEnv.PLUGIN_STATE_POINTERS.get.getMockImplementation()!(key)) },
    }
    const regionalBodies: Array<{ results?: Array<{ app_id: string, cached?: number, error?: string }> }> = []
    const regionalFetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url) === 'https://cloudflare.com/cdn-cgi/trace')
        return new Response('fl=1\nh=cloudflare.com\ncolo=CMH\nloc=US\n')
      const app = new Hono()
      app.route('/plugin_state/prewarm', prewarmRoute)
      const response = await app.request(String(url), init, regionalEnv)
      const text = await response.text()
      regionalBodies.push(JSON.parse(text) as { results?: Array<{ app_id: string, cached?: number, error?: string }> })
      return new Response(text, {
        status: response.status,
        headers: { 'content-type': 'application/json', 'cf-placement': 'remote-XXX' },
      })
    })
    vi.stubGlobal('fetch', regionalFetch)

    const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
    const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-push', set: () => {}, executionCtx: undefined } as any

    schedulePluginStatePrewarm(apiContext, [APP_ID], 1000)
    // Midway through the 1 s purge delay, EU R2+KV assembly already runs while regional fetches wait.
    await vi.advanceTimersByTimeAsync(500)
    expect(euEnv.PLUGIN_STATE_POINTERS.get).toHaveBeenCalledTimes(4)
    expect(euEnv.PLUGIN_STATE.get).toHaveBeenCalledTimes(4)
    expect(regionalFetch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => {
      const prewarmCalls = regionalFetch.mock.calls.filter(([url]) => String(url).endsWith('/plugin_state/prewarm'))
      expect(prewarmCalls).toHaveLength(PLUGIN_REGIONS.length)
      expect(regionalBodies).toHaveLength(PLUGIN_REGIONS.length)
    })
    // Every regional request used gzipped push and warmed the regional cache with 0 regional KV reads.
    const prewarmCalls = regionalFetch.mock.calls.filter(([url]) => String(url).endsWith('/plugin_state/prewarm'))
    for (const [url, init] of prewarmCalls) {
      const req = new Request(String(url), init)
      expect(req.headers.get('content-encoding')).toBe('gzip')
      const decoded = await readPrewarmRequestBody(req) as { push?: unknown }
      expect(Array.isArray(decoded.push)).toBe(true)
    }
    expect(regionalEnv.PLUGIN_STATE.get).not.toHaveBeenCalled()
    expect(regionalEnv.PLUGIN_STATE_POINTERS.get).toHaveBeenCalled()
    expect(regionalBodies).toHaveLength(PLUGIN_REGIONS.length)
    for (const body of regionalBodies) {
      const appRow = body.results?.find(row => row.app_id === APP_ID)
      expect(appRow?.cached).toBe(4)
      expect(appRow?.error).toBeUndefined()
    }
  })

  it('falls back per-app to { app_ids } when EU assembly fails and per-region when a region returns 400/413', async () => {
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    const { env: euEnv, publish } = providers()
    await publishApp(publish)
    // Second app has a pointer whose immutable KV value is not propagated yet -> EU assembly fails for it.
    const badAppId = 'com.example.fallback'
    const badKey = await pluginStateAppKey(badAppId)
    const badKv = await pluginStateImmutableKey(badKey, '3')
    await publish(badKey, '3', appDoc())
    const baseKvGet = euEnv.PLUGIN_STATE.get.getMockImplementation()!
    euEnv.PLUGIN_STATE.get.mockImplementation(async (key: string) => key === badKv ? null : baseKvGet(key))

    const sentPayloads: Array<{ host: string, encoding: string | null, body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const req = new Request(url, init)
      const host = new URL(url).hostname
      const encoding = req.headers.get('content-encoding')
      const body = await readPrewarmRequestBody(req) as Record<string, unknown>
      sentPayloads.push({ host, encoding, body })
      // Simulate an older worker on plugin.na rejecting push with 400.
      if (host === 'plugin.na.capgo.app' && body.push !== undefined)
        return new Response('{}', { status: 400 })
      const ids = Array.isArray(body.push)
        ? (body.push as PushedPluginStateApp[]).map(item => item.app_id)
        : (body.app_ids as string[])
      return Response.json({ results: ids.map(app_id => ({ app_id, revision: '5', cached: 1 })) }, { headers: { 'cf-placement': 'remote-XXX' } })
    }))

    const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
    const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-fallback', set: () => {}, executionCtx: undefined } as any
    const results = await prewarmPluginStateRegions(apiContext, [APP_ID, badAppId])

    // Healthy app sent via gzipped push, failed app sent via legacy pull { app_ids }.
    const euCalls = sentPayloads.filter(entry => entry.host === 'plugin.eu.capgo.app')
    expect(euCalls).toHaveLength(2)
    expect(euCalls.some(entry => entry.encoding === 'gzip' && Array.isArray(entry.body.push) && (entry.body.push as PushedPluginStateApp[])[0].app_id === APP_ID)).toBe(true)
    expect(euCalls.some(entry => entry.encoding === null && Array.isArray(entry.body.app_ids) && entry.body.app_ids[0] === badAppId)).toBe(true)

    // plugin.na returned 400 to push and fell back to pull { app_ids: [APP_ID] }.
    const naCalls = sentPayloads.filter(entry => entry.host === 'plugin.na.capgo.app')
    expect(naCalls.some(entry => Array.isArray(entry.body.app_ids) && entry.body.app_ids.includes(APP_ID))).toBe(true)
    expect(results.every(region => region.status === 200 && region.error === null)).toBe(true)
  })

  it('evicts both document and cached pointer when an overlapping publication lands before push write completes', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache, entries } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const pointersByKey = new Map(pushed5.entries.map(entry => [entry.logicalKey, entry.pointer]))
    const env = {
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => pointersByKey.has(key) ? { json: async () => pointersByKey.get(key) } : null) },
    }

    let pauseOlderPut!: () => void
    let releasedOlder = false
    const basePut = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (!releasedOlder && request.url === APP_URL && response.headers.get('X-Plugin-State-Revision') === '5') {
        releasedOlder = true
        await new Promise<void>((resolve) => { pauseOlderPut = resolve })
      }
      return basePut(request, response)
    })

    const app5Only: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
    const app6Only: PushedPluginStateApp = { ...pushed6, entries: [pushed6.entries[0]!] }

    const olderPromise = onRegionalHost(env, c => applyPushedPluginStateApp(c, app5Only))
    await vi.waitFor(() => expect(pauseOlderPut).toBeTypeOf('function'))

    // While rev 5's cache.put is paused, rev 6 is published in R2 and written by another overlapping push.
    pointersByKey.set(pushed6.entries[0]!.logicalKey, pushed6.entries[0]!.pointer)
    const newerResult = await onRegionalHost(env, c => applyPushedPluginStateApp(c, app6Only))
    expect(newerResult).toEqual({ app_id: APP_ID, revision: '6', cached: 1, skipped: undefined })

    pauseOlderPut()
    const olderResult = await olderPromise
    expect(olderResult).toMatchObject({
      app_id: APP_ID,
      revision: null,
      cached: 0,
      error: expect.stringContaining('publication moved during the prewarm'),
    })

    // Neither stale doc nor stale pointer survives post-write reconciliation.
    expect(entries.has(APP_URL)).toBe(false)
    const pointerUrl = await onRegionalHost(env, async (c) => {
      const helper = new CacheHelper(c)
      return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
    })
    expect(entries.has(pointerUrl)).toBe(false)
  })

  it('evicts both document and cached pointer and fails when post-write R2 reconciliation fails', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { entries } = memoryCache()
    const pushed = await pushedFixture(APP_ID, '5')
    const appOnly: PushedPluginStateApp = { ...pushed, entries: [pushed.entries[0]!] }
    const env = {
      PLUGIN_STATE_POINTERS: { get: vi.fn(async () => { throw new Error('R2 check unavailable') }) },
    }

    const result = await onRegionalHost(env, c => applyPushedPluginStateApp(c, appOnly))
    expect(result).toMatchObject({
      app_id: APP_ID,
      cached: 0,
      error: 'plugin state missing: publication check after write unavailable',
    })
    expect(entries.has(APP_URL)).toBe(false)
    const pointerUrl = await onRegionalHost(env, async (c) => {
      const helper = new CacheHelper(c)
      return buildPointerCacheRequest(helper, pushed.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
    })
    expect(entries.has(pointerUrl)).toBe(false)
  })

  it('reconciles late-finishing doc or pointer puts via waitUntil and removes stale pairs', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { cache, entries } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const app5Only: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
    const pointersByKey = new Map<string, unknown>([[pushed5.entries[0]!.logicalKey, pushed5.entries[0]!.pointer]])

    const basePut = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      // Delay pointer put past the 500 ms write deadline (lands at 800 ms).
      if (new URL(request.url).pathname === POINTER_CACHE_PATH)
        await new Promise(resolve => setTimeout(resolve, 800))
      return basePut(request, response)
    })

    runtime.key = 'workerd'
    const waitUntilPromises: Promise<unknown>[] = []
    const app = new Hono()
    let pushResult: unknown
    app.all('*', async (c) => {
      const envWithPointers = c.env as Record<string, unknown>
      void envWithPointers
      pushResult = await applyPushedPluginStateApp(c, app5Only)
      return c.json({ ok: true })
    })
    const env = {
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => pointersByKey.has(key) ? { json: async () => pointersByKey.get(key) } : null) },
    }
    const reqPending = app.request(
      'https://plugin.na.capgo.app/updates',
      { method: 'POST' },
      env,
      { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
    )

    for (let step = 0; step < 6; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    await reqPending
    expect(pushResult).toMatchObject({ cached: 0, error: 'plugin state missing: cache write timed out' })
    expect(waitUntilPromises.length).toBeGreaterThanOrEqual(1)

    // Meanwhile rev 6 lands in R2 at 600 ms, before the late pointer put settles at 800 ms.
    pointersByKey.set(pushed6.entries[0]!.logicalKey, pushed6.entries[0]!.pointer)
    for (let step = 0; step < 6; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    await Promise.all(waitUntilPromises)

    // Late background reconciliation detected rev 6 in R2 and deleted both late-written entries.
    expect(entries.has(APP_URL)).toBe(false)
    const pointerUrl = await onRegionalHost(env, async (c) => {
      const helper = new CacheHelper(c)
      return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
    })
    expect(entries.has(pointerUrl)).toBe(false)

    // Also verify R2 failure inside late reconciliation logs cleanly and deletes entries.
    cache.put.mockImplementation(basePut)
    log.mockClear()
  })

  it('reconciles pushed docs even when pointer put fails to start or hangs', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { cache, entries } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const app5Only: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }

    // 1) Insufficient operation budget (prewarmOperations(2)) refuses before starting an orphaned doc write.
    const pointers1 = new Map<string, unknown>([[pushed6.entries[0]!.logicalKey, pushed6.entries[0]!.pointer]])
    const tinyOps = prewarmOperations(2)
    const refusedEarly = await onRegionalHost({
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (k: string) => pointers1.has(k) ? { json: async () => pointers1.get(k) } : null) },
    }, c => applyPushedPluginStateApp(c, app5Only, Date.now() + 6000, tinyOps))
    expect(refusedEarly).toMatchObject({ cached: 0, error: 'plugin state missing: prewarm operation budget exhausted' })
    expect(entries.has(APP_URL)).toBe(false)

    // 2) Pointer start throws after doc put already started (workEndsAt expires while waiting for a slot):
    //    late reconciliation still runs via waitUntil and evicts stale rev 5 doc once it settles.
    const pointers2 = new Map<string, unknown>([[pushed5.entries[0]!.logicalKey, pushed5.entries[0]!.pointer]])
    const r2Get2 = vi.fn(async (key: string) => pointers2.has(key) ? { json: async () => pointers2.get(key) } : null)
    const basePut = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (request.url === APP_URL) {
        pointers2.set(pushed6.entries[0]!.logicalKey, pushed6.entries[0]!.pointer)
        await new Promise(resolve => setTimeout(resolve, 60))
      }
      return basePut(request, response)
    })
    runtime.key = 'workerd'
    const waitUntilPromises: Promise<unknown>[] = []
    const busyOps = prewarmOperations()
    // Hold 4 of 5 slots so lookup uses slot 5 and frees it, docRunning takes slot 5,
    // and pointerRunning waits until workEndsAt (20 ms) expires and throws.
    busyOps.connections.open = 4
    let caseBudgetMs = PREWARM_CLEANUP_RESERVE_MS + 20
    let caseOps = busyOps
    const app = new Hono()
    let pushOutcome: unknown
    app.all('*', async (c) => {
      pushOutcome = await applyPushedPluginStateApp(c, app5Only, Date.now() + caseBudgetMs, caseOps)
      return c.json({ ok: true })
    })
    const pending2 = app.request(
      'https://plugin.na.capgo.app/updates',
      { method: 'POST' },
      { PLUGIN_STATE_POINTERS: { get: r2Get2 } },
      { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
    )
    await vi.advanceTimersByTimeAsync(25)
    await pending2
    busyOps.connections.open -= 4
    expect(pushOutcome).toMatchObject({ cached: 0, error: 'plugin state missing: prewarm budget exhausted' })
    await vi.advanceTimersByTimeAsync(100)
    await Promise.all(waitUntilPromises)
    expect(r2Get2).toHaveBeenCalledTimes(1)
    expect(entries.has(APP_URL)).toBe(false)

    // 3) Doc put lands immediately while pointer put hangs forever: doc reconciles right away and is deleted.
    caseBudgetMs = 6000
    caseOps = prewarmOperations()
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (new URL(request.url).pathname === POINTER_CACHE_PATH)
        return await new Promise<void>(() => {})
      return basePut(request, response)
    })
    const pointers3 = new Map<string, unknown>([[pushed6.entries[0]!.logicalKey, pushed6.entries[0]!.pointer]])
    const r2Get3 = vi.fn(async (key: string) => pointers3.has(key) ? { json: async () => pointers3.get(key) } : null)
    const immediateDocWait = app.request(
      'https://plugin.na.capgo.app/updates',
      { method: 'POST' },
      { PLUGIN_STATE_POINTERS: { get: r2Get3 } },
      { waitUntil: () => {} } as unknown as ExecutionContext,
    )
    await vi.advanceTimersByTimeAsync(600)
    await immediateDocWait
    expect(r2Get3).toHaveBeenCalledTimes(1)
    expect(entries.has(APP_URL)).toBe(false)

    // 4) Doc put finishes late (700 ms) AND pointer put hangs forever: doc reconciles on its own settlement.
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (new URL(request.url).pathname === POINTER_CACHE_PATH)
        return await new Promise<void>(() => {})
      if (request.url === APP_URL)
        await new Promise(resolve => setTimeout(resolve, 700))
      return basePut(request, response)
    })
    waitUntilPromises.length = 0
    cache.delete.mockClear()
    const r2Get4 = vi.fn(async (key: string) => pointers3.has(key) ? { json: async () => pointers3.get(key) } : null)
    const lateDocPending = app.request(
      'https://plugin.na.capgo.app/updates',
      { method: 'POST' },
      { PLUGIN_STATE_POINTERS: { get: r2Get4 } },
      { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
    )
    for (let step = 0; step < 6; step++) {
      await new Promise(resolve => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(100)
    }
    await lateDocPending
    expect(r2Get4).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    // Await only docLate settlement without waiting on any hanging pointer promise.
    await expect(waitUntilPromises[0]).resolves.toBe(false)
    expect(r2Get4).toHaveBeenCalledTimes(1)
    expect(cache.delete).toHaveBeenCalled()
    expect(entries.has(APP_URL)).toBe(false)
  })

  it('deletes the pointer before the document on eviction', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const pointersByKey = new Map(pushed5.entries.map(entry => [entry.logicalKey, entry.pointer]))
    const env = {
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => pointersByKey.has(key) ? { json: async () => pointersByKey.get(key) } : null) },
    }

    let pauseOlderPut!: () => void
    let releasedOlder = false
    const basePut = cache.put.getMockImplementation()!
    const baseDelete = cache.delete.getMockImplementation()!
    const deleteOrder: string[] = []
    cache.delete.mockImplementation(async (request: Request) => {
      deleteOrder.push(new URL(request.url).pathname === POINTER_CACHE_PATH ? 'pointer' : 'doc')
      return baseDelete(request)
    })
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (!releasedOlder && request.url === APP_URL && response.headers.get('X-Plugin-State-Revision') === '5') {
        releasedOlder = true
        await new Promise<void>((resolve) => { pauseOlderPut = resolve })
      }
      return basePut(request, response)
    })

    const olderPromise = onRegionalHost(env, c => applyPushedPluginStateApp(c, { ...pushed5, entries: [pushed5.entries[0]!] }))
    await vi.waitFor(() => expect(pauseOlderPut).toBeTypeOf('function'))
    pointersByKey.set(pushed6.entries[0]!.logicalKey, pushed6.entries[0]!.pointer)
    await onRegionalHost(env, c => applyPushedPluginStateApp(c, { ...pushed6, entries: [pushed6.entries[0]!] }))
    pauseOlderPut()
    await olderPromise
    expect(deleteOrder.indexOf('pointer')).toBeGreaterThanOrEqual(0)
    expect(deleteOrder.indexOf('doc')).toBeGreaterThan(deleteOrder.indexOf('pointer'))
  })

  it('cleans up a late pointer when R2 reconciliation fails after a timed-out pointer put', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      const { cache, entries } = memoryCache()
      const pushed = await pushedFixture(APP_ID, '5')
      const appOnly: PushedPluginStateApp = { ...pushed, entries: [pushed.entries[0]!] }
      const basePut = cache.put.getMockImplementation()!
      cache.put.mockImplementation(async (request: Request, response: Response) => {
        if (new URL(request.url).pathname === POINTER_CACHE_PATH)
          await new Promise(resolve => setTimeout(resolve, 2_000))
        return basePut(request, response)
      })
      let r2Reads = 0
      const env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => {
          r2Reads++
          if (r2Reads === 1)
            throw new Error('R2 check unavailable')
          return { json: async () => pushed.entries[0]!.pointer }
        }) },
      }
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let pushOutcome: unknown
      app.all('*', async (c) => {
        pushOutcome = await applyPushedPluginStateApp(c, appOnly, Date.now() + 6000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(550)
      await pending
      const outcome = pushOutcome
      expect(outcome).toMatchObject({ cached: 0, error: 'plugin state missing: publication check after write unavailable' })
      expect(waitUntilPromises.length).toBeGreaterThan(0)
      await vi.advanceTimersByTimeAsync(2_500)
      await Promise.all(waitUntilPromises)
      expect(entries.has(APP_URL)).toBe(false)
      const pointerUrl = await onRegionalHost(env, async (c) => {
        const helper = new CacheHelper(c)
        return buildPointerCacheRequest(helper, pushed.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
      })
      expect(entries.has(pointerUrl)).toBe(false)
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('treats a failed pointer cache put as a miss after reconciling the doc', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache, entries } = memoryCache()
    const pushed = await pushedFixture(APP_ID, '5')
    const appOnly: PushedPluginStateApp = { ...pushed, entries: [pushed.entries[0]!] }
    const basePut = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (new URL(request.url).pathname === POINTER_CACHE_PATH)
        throw new Error('pointer put failed')
      return basePut(request, response)
    })
    const outcome = await onRegionalHost({}, c => applyPushedPluginStateApp(c, appOnly, Date.now() + 6000, prewarmOperations()))
    expect(outcome).toMatchObject({ cached: 0, error: 'plugin state missing: cache pointer write failed' })
    expect(entries.has(APP_URL)).toBe(false)
  })

  it('pipelines push batches so one stalled region does not block later batches for healthy regions', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    stubFakeAbortSignalTimeout()
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()
      const appIds = Array.from({ length: PREWARM_MAX_APPS * 3 + 2 }, (_, i) => `com.example.pipe${i}`)
      for (const id of appIds)
        await publish(await pluginStateAppKey(id), '1', { ...appDoc([], []), app_id: id })

      const stalledOrigin = new URL(PLUGIN_REGIONS[0]!.url).origin
      const expectedHealthyCalls = (PLUGIN_REGIONS.length - 1) * 4
      let stalledInflight = 0
      let maxStalledInflight = 0
      const batchCalls: Array<{ origin: string, appIds: string[] }> = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const origin = new URL(String(url)).origin
        if (origin === stalledOrigin) {
          stalledInflight++
          maxStalledInflight = Math.max(maxStalledInflight, stalledInflight)
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              stalledInflight--
              reject(new Error('The operation was aborted due to timeout'))
            }, { once: true })
          })
        }
        const decoded = await readPrewarmRequestBody(new Request(String(url), init)) as { push?: Array<{ app_id: string }> }
        const reqApps = (decoded.push ?? []).map(app => app.app_id)
        await new Promise<void>(resolve => { queueMicrotask(() => queueMicrotask(() => resolve())) })
        batchCalls.push({ origin, appIds: reqApps })
        return new Response(JSON.stringify({
          colo: 'CMH',
          results: reqApps.map(app_id => ({ app_id, revision: '1', cached: 4 })),
        }), { status: 200, headers: { 'content-type': 'application/json', 'cf-placement': 'remote-CMH' } })
      }))

      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-pipe', set: () => {}, executionCtx: undefined } as any
      const runPromise = prewarmPluginStateRegions(apiContext, appIds)

      // Well before the 8 s stalled-region timeout, every healthy region finishes all 4 batches (not just the first region).
      await vi.waitFor(() => {
        const healthyCallsBeforeTimeout = batchCalls.filter(call => call.origin !== stalledOrigin)
        expect(healthyCallsBeforeTimeout).toHaveLength(expectedHealthyCalls)
        const healthyWarmedApps = new Set(healthyCallsBeforeTimeout.flatMap(call => call.appIds))
        expect(healthyWarmedApps.size).toBe(appIds.length)
      }, { timeout: 2_000, interval: 10 })
      expect(maxStalledInflight).toBe(1)

      await vi.advanceTimersByTimeAsync(PREWARM_CALL_TIMEOUT_MS * 2 + 4_100)
      const results = await runPromise
      expect(results.filter(r => r.region === PLUGIN_REGIONS[0]!.name).every(r => r.status === null)).toBe(true)
      expect(results.filter(r => r.region !== PLUGIN_REGIONS[0]!.name && r.status === 200)).toHaveLength(expectedHealthyCalls)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('chains background document deletion when pointer deletion times out during eviction', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }

      const baseDelete = cache.delete.getMockImplementation()!
      cache.delete.mockImplementation(async (request: Request) => {
        if (new URL(request.url).pathname === POINTER_CACHE_PATH)
          await new Promise(resolve => setTimeout(resolve, 1_500))
        return baseDelete(request)
      })

      let r2Reads = 0
      const env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => {
          r2Reads++
          return { json: async () => (r2Reads >= 1 ? pushed6 : pushed5).entries[0]!.pointer }
        }) },
      }
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let outcome: unknown
      app.all('*', async (c) => {
        outcome = await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(1_100)
      await pending
      expect(outcome).toMatchObject({ cached: 0, error: expect.stringContaining('entry removal still pending') })
      expect(waitUntilPromises.length).toBeGreaterThan(0)

      await vi.advanceTimersByTimeAsync(1_000)
      await Promise.all(waitUntilPromises)
      const pointerUrl = await onRegionalHost(env, async (c) => {
        const helper = new CacheHelper(c)
        return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
      })
      expect(entries.has(pointerUrl)).toBe(false)
      expect(entries.has(APP_URL)).toBe(false)
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('reports the kept newer revision and omits skipped unpublished state on superseded pushes', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    memoryCache()
    const pushed6 = await pushedFixture(APP_ID, '6')
    const app6: PushedPluginStateApp = { ...pushed6, entries: [pushed6.entries[0]!] }
    expect(await onRegionalHost({}, c => applyPushedPluginStateApp(c, app6, Date.now() + 6000, prewarmOperations()))).toEqual({
      app_id: APP_ID,
      revision: '6',
      cached: 1,
      skipped: undefined,
    })

    // 1. Superseded via isolate high-water mark with an older "unpublished" (value: null) push:
    const pushed5Unpublished: PushedPluginStateApp = {
      app_id: APP_ID,
      revision: '5',
      entries: [{
        ...pushed6.entries[0]!,
        pointer: { f: 1, generation: '5', kvKey: null },
        revision: '5',
        value: null,
      }],
    }
    expect(await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed5Unpublished, Date.now() + 6000, prewarmOperations()))).toEqual({
      app_id: APP_ID,
      revision: '6',
      cached: 0,
      skipped: undefined,
    })

    // 2. Superseded via Cache API header check after resetting isolate memory:
    resetPluginStateMemory()
    expect(await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed5Unpublished, Date.now() + 6000, prewarmOperations()))).toEqual({
      app_id: APP_ID,
      revision: '6',
      cached: 0,
      skipped: undefined,
    })

    // 3. Superseded app push whose secondary entry fails still reports the kept revision ('6').
    const { cache } = memoryCache()
    resetPluginStateMemory()
    await onRegionalHost({}, c => applyPushedPluginStateApp(c, app6, Date.now() + 6000, prewarmOperations()))
    const basePut = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (request.url !== APP_URL && new URL(request.url).pathname !== POINTER_CACHE_PATH)
        throw new Error('secondary cache write failed')
      return basePut(request, response)
    })
    const pushed5 = await pushedFixture(APP_ID, '5')
    expect(await onRegionalHost({}, c => applyPushedPluginStateApp(c, pushed5, Date.now() + 6000, prewarmOperations()))).toEqual({
      app_id: APP_ID,
      revision: '6',
      cached: 0,
      error: 'plugin state missing: cache write failed',
    })
  })

  it('registers timed-out document deletion in removeEntry with background waitUntil', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }

      const baseDelete = cache.delete.getMockImplementation()!
      cache.delete.mockImplementation(async (request: Request) => {
        if (request.url === APP_URL)
          await new Promise(resolve => setTimeout(resolve, 1_500))
        return baseDelete(request)
      })

      const env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => ({ json: async () => pushed6.entries[0]!.pointer })) },
      }
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let outcome: unknown
      app.all('*', async (c) => {
        outcome = await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(1_100)
      await pending
      expect(outcome).toMatchObject({ cached: 0, error: expect.stringContaining('entry removal still pending') })
      expect(waitUntilPromises.length).toBeGreaterThan(0)
      expect(entries.has(APP_URL)).toBe(true)

      await vi.advanceTimersByTimeAsync(1_000)
      await Promise.all(waitUntilPromises)
      expect(entries.has(APP_URL)).toBe(false)
    }
    finally {
      vi.useRealTimers()
    }
  })

  function makeIncompressiblePayload(length: number, seedStart: number) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let seed = seedStart >>> 0
    const chars = Array.from({ length }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return alphabet[seed >>> 26]!
    })
    return chars.join('')
  }

  it('falls back uncompressed push body larger than PUSH_MAX_INFLIGHT_BYTES to app_ids', async () => {
    const compressionStream = globalThis.CompressionStream
    vi.stubGlobal('CompressionStream', undefined)
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()
      const appId = 'com.example.hugeidentity'
      const versionId = 880
      await publish(await pluginStateAppKey(appId), '1', {
        ...appDoc([channelRow(1, { id: versionId, name: '1.0.0' })], [versionId]),
        app_id: appId,
      })
      await publish(await pluginStateVersionKey(appId, '1.0.0'), '1', { id: versionId, owner_org: OWNER, deleted: false })
      await publish(pluginStateManifestKey(versionId), '1', {
        f: 1,
        built_at: 1,
        version_id: versionId,
        app_id: appId,
        deleted: false,
        entries: [{ file_name: 'bundle.js', file_hash: makeIncompressiblePayload(8_500_000, 424_242), s3_path: 'bundle.js' }],
        sizes: [],
      })

      const pushAppsSeen: string[] = []
      const pullAppsSeen: string[] = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const req = new Request(String(url), init)
        const decoded = await readPrewarmRequestBody(req) as { push?: PushedPluginStateApp[], app_ids?: string[] }
        if (Array.isArray(decoded.push))
          pushAppsSeen.push(...decoded.push.map(app => app.app_id))
        else
          pullAppsSeen.push(...(decoded.app_ids ?? []))
        const ids = decoded.push?.map(app => app.app_id) ?? decoded.app_ids ?? []
        return Response.json({ results: ids.map(id => ({ app_id: id, revision: '1', cached: 1 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const apiContext = { env: euEnv, req: { url: 'https://api.capgo.app/triggers/updates_cache_purge', raw: new Request('https://api.capgo.app/triggers/updates_cache_purge'), header: () => undefined }, get: () => 'req-huge', set: () => {}, executionCtx: undefined } as any
      await prewarmPluginStateRegions(apiContext, [appId])
      expect(pushAppsSeen).toHaveLength(0)
      expect(pullAppsSeen).toContain(appId)
    }
    finally {
      vi.stubGlobal('CompressionStream', compressionStream)
    }
  })

  it('falls back oversized pending push groups to app_ids when inflight room does not open before assembly deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()

      const appIds = ['com.example.cap1', 'com.example.cap2', 'com.example.cap3']
      for (const [idx, appId] of appIds.entries()) {
        const versionId = 900 + idx
        await publish(await pluginStateAppKey(appId), '1', {
          ...appDoc([channelRow(1, { id: versionId, name: '1.0.0' })], [versionId]),
          app_id: appId,
        })
        await publish(await pluginStateVersionKey(appId, '1.0.0'), '1', { id: versionId, owner_org: OWNER, deleted: false })
        await publish(pluginStateManifestKey(versionId), '1', {
          f: 1,
          built_at: 1,
          version_id: versionId,
          app_id: appId,
          deleted: false,
          entries: [{ file_name: 'bundle.js', file_hash: makeIncompressiblePayload(5_000_000, (idx + 1) * 97_531), s3_path: 'bundle.js' }],
          sizes: [],
        })
      }

      const inflightCapBytes = MAX_PUSH_PREWARM_COMPRESSED_BYTES * 2
      const stalledOrigin = new URL(PLUGIN_REGIONS[0]!.url).origin
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      const heldResponses: (() => void)[] = []
      let releaseBlocked = false
      const pushAppsSeen: string[] = []
      const pullAppsSeen: string[] = []
      const activePushBytesByBatch = new Set<number>()
      let currentPushInflight = 0
      let maxPushInflight = 0

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const origin = new URL(String(url)).origin
        const req = new Request(String(url), init)
        const decoded = await readPrewarmRequestBody(req) as { push?: PushedPluginStateApp[], app_ids?: string[] }
        if (Array.isArray(decoded.push)) {
          const apps = decoded.push.map(app => app.app_id)
          pushAppsSeen.push(...apps)
          const compressedBytes = (init?.body as Uint8Array | undefined)?.byteLength ?? 0
          const batchKey = apps.length === 1 ? appIds.indexOf(apps[0]!) : -1
          if (batchKey >= 0 && !activePushBytesByBatch.has(batchKey)) {
            activePushBytesByBatch.add(batchKey)
            currentPushInflight += compressedBytes
            maxPushInflight = Math.max(maxPushInflight, currentPushInflight)
          }
          if (origin === stalledOrigin && !releaseBlocked) {
            await new Promise<void>(resolve => heldResponses.push(resolve))
          }
          if (origin === stalledOrigin && batchKey >= 0 && activePushBytesByBatch.has(batchKey)) {
            activePushBytesByBatch.delete(batchKey)
            currentPushInflight -= compressedBytes
          }
          return Response.json({ results: apps.map(app_id => ({ app_id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
        }
        const ids = decoded.app_ids ?? []
        pullAppsSeen.push(...ids)
        return Response.json({ results: ids.map(app_id => ({ app_id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-cap', set: () => {}, executionCtx: undefined } as any
      const runPromise = prewarmPluginStateRegions(apiContext, appIds)

      // Batch 1 (cap1) and Batch 2 (cap2) start (~7.5 MiB total); Batch 3 (cap3) waits on waitForInflightRoom (timer <= 4_000 ms).
      await vi.waitFor(() => {
        expect(heldResponses.length).toBeGreaterThanOrEqual(1)
        const waitedForRoom = setTimeoutSpy.mock.calls.some(([, ms]) => typeof ms === 'number' && ms > 0 && ms <= 4_000)
        expect(waitedForRoom).toBe(true)
      }, { timeout: 5_000, interval: 10 })

      await vi.advanceTimersByTimeAsync(4_100)
      await vi.waitFor(() => {
        expect(pullAppsSeen).toContain('com.example.cap3')
      }, { timeout: 2_000, interval: 10 })

      releaseBlocked = true
      for (const release of heldResponses.splice(0))
        release()

      const results = await runPromise
      expect(maxPushInflight).toBeLessThanOrEqual(inflightCapBytes)
      expect(pushAppsSeen).not.toContain('com.example.cap3')
      expect(pullAppsSeen).toContain('com.example.cap3')
      expect(results.every(r => r.status === 200)).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('reserves shared push byte capacity atomically across overlapping runs waiting on the same release', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()

      const appIds = ['com.example.atomic1', 'com.example.atomic2', 'com.example.atomic3', 'com.example.atomic4']
      for (const [idx, appId] of appIds.entries()) {
        const versionId = 950 + idx
        await publish(await pluginStateAppKey(appId), '1', {
          ...appDoc([channelRow(1, { id: versionId, name: '1.0.0' })], [versionId]),
          app_id: appId,
        })
        await publish(await pluginStateVersionKey(appId, '1.0.0'), '1', { id: versionId, owner_org: OWNER, deleted: false })
        await publish(pluginStateManifestKey(versionId), '1', {
          f: 1,
          built_at: 1,
          version_id: versionId,
          app_id: appId,
          deleted: false,
          entries: [{ file_name: 'bundle.js', file_hash: makeIncompressiblePayload(5_000_000, (idx + 1) * 51_423), s3_path: 'bundle.js' }],
          sizes: [],
        })
      }

      const inflightCapBytes = MAX_PUSH_PREWARM_COMPRESSED_BYTES * 2
      const stalledOrigin = new URL(PLUGIN_REGIONS[0]!.url).origin
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
      const kvGetSpy = vi.spyOn(euEnv.PLUGIN_STATE as any, 'get')
      const heldByApp = new Map<string, () => void>()
      let releaseAll = false
      const pushAppsSeen: string[] = []
      const pullAppsSeen: string[] = []
      const activePushBytesByApp = new Map<string, number>()
      let currentPushInflight = 0
      let maxPushInflight = 0

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const origin = new URL(String(url)).origin
        const req = new Request(String(url), init)
        const decoded = await readPrewarmRequestBody(req) as { push?: PushedPluginStateApp[], app_ids?: string[] }
        if (Array.isArray(decoded.push)) {
          const apps = decoded.push.map(app => app.app_id)
          pushAppsSeen.push(...apps)
          const compressedBytes = (init?.body as Uint8Array | undefined)?.byteLength ?? 0
          const key = apps.length === 1 ? apps[0]! : ''
          if (key && !activePushBytesByApp.has(key)) {
            activePushBytesByApp.set(key, compressedBytes)
            currentPushInflight += compressedBytes
            maxPushInflight = Math.max(maxPushInflight, currentPushInflight)
          }
          if (origin === stalledOrigin) {
            if (!releaseAll)
              await new Promise<void>(resolve => heldByApp.set(key, resolve))
            if (key && activePushBytesByApp.has(key)) {
              currentPushInflight -= activePushBytesByApp.get(key)!
              activePushBytesByApp.delete(key)
            }
          }
          return Response.json({ results: apps.map(app_id => ({ app_id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
        }
        const ids = decoded.app_ids ?? []
        pullAppsSeen.push(...ids)
        return Response.json({ results: ids.map(app_id => ({ app_id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-atomic', set: () => {}, executionCtx: undefined } as any

      // Run 1 occupies ~7.5 MiB with atomic1 + atomic2 (both blocked at stalledOrigin).
      const run1 = prewarmPluginStateRegions(apiContext, ['com.example.atomic1', 'com.example.atomic2'])
      await vi.waitFor(() => {
        expect(heldByApp.has('com.example.atomic1')).toBe(true)
        expect(pushAppsSeen).toContain('com.example.atomic2')
      }, { timeout: 5_000, interval: 10 })

      // Overlapping Runs 2 and 3 both wait for shared byte capacity on the same request.
      const run2 = prewarmPluginStateRegions(apiContext, ['com.example.atomic3'])
      const run3 = prewarmPluginStateRegions(apiContext, ['com.example.atomic4'])
      await vi.waitFor(() => {
        // 4 apps x (app + version + manifest): every assembly read is done, so only room waits remain.
        expect(kvGetSpy).toHaveBeenCalledTimes(12)
        const cleared = new Set(clearTimeoutSpy.mock.calls.map(([timer]) => timer))
        const roomWaits = setTimeoutSpy.mock.calls.filter(([, ms], index) =>
          typeof ms === 'number' && ms > 1_500 && ms <= 4_000 && !cleared.has(setTimeoutSpy.mock.results[index]!.value))
        expect(roomWaits).toHaveLength(2)
      }, { timeout: 5_000, interval: 10 })

      // Releasing only atomic1 frees ~3.75 MiB and wakes both waiters: only one may reserve push room.
      heldByApp.get('com.example.atomic1')!()
      heldByApp.delete('com.example.atomic1')
      await vi.waitFor(() => {
        const admittedLater = ['com.example.atomic3', 'com.example.atomic4'].filter(id => pushAppsSeen.includes(id))
        expect(admittedLater).toHaveLength(1)
      }, { timeout: 5_000, interval: 10 })

      // The remaining waiter stays queued until its assembly deadline and falls back to { app_ids }.
      await vi.advanceTimersByTimeAsync(4_100)
      await vi.waitFor(() => {
        const fallenBack = ['com.example.atomic3', 'com.example.atomic4'].filter(id => pullAppsSeen.includes(id))
        expect(fallenBack).toHaveLength(1)
      }, { timeout: 2_000, interval: 10 })

      releaseAll = true
      for (const release of heldByApp.values())
        release()
      heldByApp.clear()

      const allResults = (await Promise.all([run1, run2, run3])).flat()
      expect(maxPushInflight).toBeLessThanOrEqual(inflightCapBytes)
      expect(['com.example.atomic3', 'com.example.atomic4'].filter(id => pushAppsSeen.includes(id))).toHaveLength(1)
      expect(['com.example.atomic3', 'com.example.atomic4'].filter(id => pullAppsSeen.includes(id))).toHaveLength(1)
      expect(allResults.every(r => r.status === 200)).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('shares push in-flight byte budget across four overlapping runs of one invocation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()
      const inflightCapBytes = MAX_PUSH_PREWARM_COMPRESSED_BYTES * 2
      const stalledOrigin = new URL(PLUGIN_REGIONS[0]!.url).origin
      const runAppIds = (run: number) => [`com.example.cap4r${run}.a`, `com.example.cap4r${run}.b`]
      for (const [run, appId, idx] of [0, 1, 2, 3].flatMap(run => runAppIds(run).map((appId, idx) => [run, appId, idx] as const))) {
        const versionId = 1_100 + run * 10 + idx
        await publish(await pluginStateAppKey(appId), '1', {
          ...appDoc([channelRow(1, { id: versionId, name: '1.0.0' })], [versionId]),
          app_id: appId,
        })
        await publish(await pluginStateVersionKey(appId, '1.0.0'), '1', { id: versionId, owner_org: OWNER, deleted: false })
        await publish(pluginStateManifestKey(versionId), '1', {
          f: 1,
          built_at: 1,
          version_id: versionId,
          app_id: appId,
          deleted: false,
          entries: [{ file_name: 'bundle.js', file_hash: makeIncompressiblePayload(5_000_000, versionId * 11_371), s3_path: 'bundle.js' }],
          sizes: [],
        })
      }

      const heldByRun = new Map<number, () => void>()
      let releaseAll = false
      let maxObservedInflight = 0

      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const origin = new URL(String(url)).origin
        const req = new Request(String(url), init)
        const decoded = await readPrewarmRequestBody(req) as { push?: PushedPluginStateApp[] }
        if (!Array.isArray(decoded.push)) {
          const ids = (decoded as { app_ids?: string[] }).app_ids ?? []
          return Response.json({ results: ids.map(app_id => ({ app_id, revision: '1', cached: 1 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
        }
        const apps = decoded.push.map(app => app.app_id)
        const runKey = Number(apps[0]?.match(/cap4r(\d)/)?.[1] ?? -1)
        if (origin === stalledOrigin) {
          if (!releaseAll && runKey >= 0)
            await new Promise<void>(resolve => heldByRun.set(runKey, resolve))
          heldByRun.delete(runKey)
        }
        return Response.json({ results: apps.map(app_id => ({ app_id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-cap4', set: () => {}, executionCtx: undefined } as any
      const pending: Promise<unknown>[] = []
      for (let run = 0; run < 4; run++) {
        pending.push(prewarmPluginStateRegions(apiContext, runAppIds(run)))
        if (run < 3)
          await vi.advanceTimersByTimeAsync(1_000)
      }
      await vi.waitFor(() => {
        maxObservedInflight = Math.max(maxObservedInflight, pushInflightBytesForTests(apiContext))
        expect(maxObservedInflight).toBeGreaterThan(inflightCapBytes / 2)
        expect(maxObservedInflight).toBeLessThanOrEqual(inflightCapBytes)
        expect(heldByRun.size).toBeGreaterThan(0)
      }, { timeout: 5_000, interval: 10 })
      releaseAll = true
      for (const release of heldByRun.values())
        release()
      heldByRun.clear()
      await vi.advanceTimersByTimeAsync(PREWARM_CALL_TIMEOUT_MS + 4_100)
      const results = (await Promise.all(pending)).flat() as Array<{ status: number | null }>
      expect(maxObservedInflight).toBeLessThanOrEqual(inflightCapBytes)
      expect(results.filter(r => r.status === 200).length).toBeGreaterThan(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('repairs missing or stale pointers on equal-generation retries without rewriting documents', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache, entries } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const app5Only: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
    const app6Only: PushedPluginStateApp = { ...pushed6, entries: [pushed6.entries[0]!] }

    const pointerUrl = await onRegionalHost({}, async (c) => {
      const helper = new CacheHelper(c)
      return buildPointerCacheRequest(helper, pushed6.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
    })

    // Seed complete generation 6, then delete only the pointer to simulate a partial push.
    await onRegionalHost({}, c => applyPushedPluginStateApp(c, app6Only))
    cache.put.mockClear()
    entries.delete(pointerUrl)

    const repairedMissing = await onRegionalHost({}, c => applyPushedPluginStateApp(c, app6Only))
    expect(repairedMissing).toEqual({ app_id: APP_ID, revision: '6', cached: 1, skipped: undefined })
    expect(cache.put).toHaveBeenCalledTimes(1)
    expect(new URL(cache.put.mock.calls[0]![0].url).pathname).toBe(POINTER_CACHE_PATH)
    expect(JSON.parse(entries.get(pointerUrl)!.body)).toMatchObject({ p: { generation: '6' } })

    // Overwrite pointer with older rev 5: equal-gen retry repairs only the pointer back to rev 6.
    cache.put.mockClear()
    entries.set(pointerUrl, { body: JSON.stringify({ p: app5Only.entries[0]!.pointer }), headers: new Headers() })
    const repairedOlder = await onRegionalHost({}, c => applyPushedPluginStateApp(c, app6Only))
    expect(repairedOlder).toEqual({ app_id: APP_ID, revision: '6', cached: 1, skipped: undefined })
    expect(cache.put).toHaveBeenCalledTimes(1)
    expect(new URL(cache.put.mock.calls[0]![0].url).pathname).toBe(POINTER_CACHE_PATH)
    expect(JSON.parse(entries.get(pointerUrl)!.body)).toMatchObject({ p: { generation: '6' } })

    // Complete equal-generation pair stays untouched (0 puts).
    cache.put.mockClear()
    const unchanged = await onRegionalHost({}, c => applyPushedPluginStateApp(c, app6Only))
    expect(unchanged).toEqual({ app_id: APP_ID, revision: '6', cached: 0, skipped: undefined })
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('preserves newer replacement docs on deferred delete and skips duplicate deletes on pointer failure', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
      const pointerUrl = await onRegionalHost({}, async (c) => {
        const helper = new CacheHelper(c)
        return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
      })

      const baseDelete = cache.delete.getMockImplementation()!
      cache.delete.mockImplementation(async (request: Request) => {
        if (new URL(request.url).pathname === POINTER_CACHE_PATH)
          await new Promise(resolve => setTimeout(resolve, 1_500))
        return baseDelete(request)
      })
      const r2Env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => ({ json: async () => pushed6.entries[0]!.pointer })) },
      }
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let outcome: unknown
      app.all('*', async (c) => {
        outcome = await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        r2Env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(1_100)
      await pending
      expect(outcome).toMatchObject({ cached: 0, error: expect.stringContaining('entry removal still pending') })
      expect(waitUntilPromises.length).toBeGreaterThan(0)

      // A newer rev-6 document writes into Cache API before the timed-out pointer deletion completes.
      entries.set(APP_URL, {
        body: JSON.stringify({ v: pushed6.entries[0]!.value }),
        headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: '6' }),
      })

      await vi.advanceTimersByTimeAsync(1_000)
      await Promise.all(waitUntilPromises)
      expect(entries.has(pointerUrl)).toBe(false)
      expect(entries.get(APP_URL)?.headers.get(PLUGIN_STATE_CACHE.revisionHeader)).toBe('6')

      // Pointer write fails while reconcileAfterDocPut already saw rev 6 and removed the entry: no second delete pass.
      vi.useRealTimers()
      entries.clear()
      cache.delete.mockImplementation(baseDelete)
      cache.delete.mockClear()
      const basePut = cache.put.getMockImplementation()!
      cache.put.mockImplementation(async (request: Request, response: Response) => {
        if (new URL(request.url).pathname === POINTER_CACHE_PATH)
          throw new Error('pointer put failed')
        return basePut(request, response)
      })
      const noDupOutcome = await onRegionalHost(r2Env, c => applyPushedPluginStateApp(c, appOnly5, Date.now() + 6000, prewarmOperations()))
      expect(noDupOutcome).toMatchObject({ cached: 0, error: 'plugin state missing: cache pointer write failed' })
      expect(cache.delete).toHaveBeenCalledTimes(2)
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('reconciles a landed pointer immediately against R2 even if the document write stalls forever', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
      const basePut = cache.put.getMockImplementation()!
      cache.put.mockImplementation(async (request: Request, response: Response) => {
        if (request.url === APP_URL)
          return await new Promise<void>(() => {})
        return basePut(request, response)
      })
      let releaseR2!: () => void
      const r2Gate = new Promise<void>((resolve) => { releaseR2 = resolve })
      const env = {
        PLUGIN_STATE_POINTERS: {
          get: vi.fn(async () => {
            await r2Gate
            return { json: async () => pushed6.entries[0]!.pointer }
          }),
        },
      }
      const pointerUrl = await onRegionalHost(env, async (c) => {
        const helper = new CacheHelper(c)
        return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
      })
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let outcome: unknown
      app.all('*', async (c) => {
        outcome = await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(550)
      await pending
      expect(outcome).toMatchObject({ cached: 0, error: 'plugin state missing: cache write timed out' })
      expect(waitUntilPromises.length).toBeGreaterThan(0)
      await vi.waitFor(() => {
        expect(entries.has(pointerUrl)).toBe(true)
        expect(JSON.parse(entries.get(pointerUrl)!.body)).toMatchObject({ p: { generation: '5' } })
      }, { timeout: 2_000, interval: 10 })

      // Release R2 with gen 6: even with docRunning still unsettled, the independent pointer check removes rev-5 pointer.
      releaseR2()
      await vi.waitFor(() => {
        expect(entries.has(pointerUrl)).toBe(false)
      }, { timeout: 2_000, interval: 10 })
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('deletes a late older document on deferred delete even when isolate high-water mark is newer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
      const appOnly6: PushedPluginStateApp = { ...pushed6, entries: [pushed6.entries[0]!] }

      let releaseRev5DocPut!: () => void
      let holdRev5Put = true
      const basePut = cache.put.getMockImplementation()!
      cache.put.mockImplementation(async (request: Request, response: Response) => {
        if (holdRev5Put && request.url === APP_URL && response.headers.get(PLUGIN_STATE_CACHE.revisionHeader) === '5') {
          holdRev5Put = false
          await new Promise<void>((resolve) => { releaseRev5DocPut = resolve })
        }
        return basePut(request, response)
      })
      const baseDelete = cache.delete.getMockImplementation()!
      cache.delete.mockImplementation(async (request: Request) => {
        if (new URL(request.url).pathname === POINTER_CACHE_PATH)
          await new Promise(resolve => setTimeout(resolve, 2_500))
        return baseDelete(request)
      })
      const r2Env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => ({ json: async () => pushed6.entries[0]!.pointer })) },
      }
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let outcome5: unknown
      app.all('*', async (c) => {
        outcome5 = await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending5 = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        r2Env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.waitFor(() => expect(releaseRev5DocPut).toBeTypeOf('function'), { timeout: 2_000, interval: 10 })
      await vi.advanceTimersByTimeAsync(550)
      await pending5
      expect(outcome5).toMatchObject({ cached: 0, error: 'plugin state missing: cache write timed out' })
      expect(waitUntilPromises.length).toBeGreaterThan(0)

      // Generation 6 completes and records isolate high-water mark '6', then late rev-5 overwrites APP_URL.
      const outcome6 = await onRegionalHost(r2Env, c => applyPushedPluginStateApp(c, appOnly6, Date.now() + 6_000, prewarmOperations()))
      expect(outcome6).toEqual({ app_id: APP_ID, revision: '6', cached: 1, skipped: undefined })
      releaseRev5DocPut()
      await vi.advanceTimersByTimeAsync(100)
      await vi.waitFor(() => expect(entries.get(APP_URL)?.headers.get(PLUGIN_STATE_CACHE.revisionHeader)).toBe('5'), { timeout: 2_000, interval: 10 })

      // Advance past the 2s reconciliation + 2.5s timed-out pointer deletion so deferred deleteDocFallback runs.
      await vi.advanceTimersByTimeAsync(5_000)
      await Promise.all(waitUntilPromises)
      expect(entries.has(APP_URL)).toBe(false)
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('evicts a stale equal-generation document when the cached pointer is strictly newer', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { entries } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
    const pointerUrl = await onRegionalHost({}, async (c) => {
      const helper = new CacheHelper(c)
      return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
    })

    // Seed stale rev-5 document paired with a newer rev-6 pointer.
    entries.set(APP_URL, {
      body: JSON.stringify({ v: pushed5.entries[0]!.value }),
      headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: '5' }),
    })
    entries.set(pointerUrl, {
      body: JSON.stringify({ p: pushed6.entries[0]!.pointer }),
      headers: new Headers(),
    })

    const outcome = await onRegionalHost({}, c => applyPushedPluginStateApp(c, appOnly5))
    expect(outcome).toEqual({ app_id: APP_ID, revision: '6', cached: 0, skipped: undefined })
    expect(entries.has(APP_URL)).toBe(false)
    expect(entries.has(pointerUrl)).toBe(true)
    expect(JSON.parse(entries.get(pointerUrl)!.body)).toMatchObject({ p: { generation: '6' } })
  })

  it('treats a failed equal-generation document recheck as unavailable', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const { cache, entries } = memoryCache()
    const pushed5 = await pushedFixture(APP_ID, '5')
    const pushed6 = await pushedFixture(APP_ID, '6')
    const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
    const pointerUrl = await onRegionalHost({}, async (c) => {
      const helper = new CacheHelper(c)
      return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
    })

    entries.set(APP_URL, {
      body: JSON.stringify({ v: pushed5.entries[0]!.value }),
      headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: '5' }),
    })
    entries.set(pointerUrl, {
      body: JSON.stringify({ p: pushed6.entries[0]!.pointer }),
      headers: new Headers(),
    })

    const baseMatch = cache.match.getMockImplementation()!
    let appDocLookups = 0
    cache.match.mockImplementation(async (request: Request) => {
      if (request.url === APP_URL) {
        appDocLookups++
        if (appDocLookups >= 2)
          throw new Error('cache unavailable')
      }
      return baseMatch(request)
    })

    const outcome = await onRegionalHost({}, c => applyPushedPluginStateApp(c, appOnly5))
    expect(outcome).toMatchObject({
      cached: 0,
      error: 'plugin state missing: publication moved during the prewarm; cache lookup unavailable',
    })
    expect(appDocLookups).toBeGreaterThanOrEqual(2)
    expect(entries.has(APP_URL)).toBe(true)
    expect(entries.get(APP_URL)!.headers.get(PLUGIN_STATE_CACHE.revisionHeader)).toBe('5')
  })

  it('treats a failed deferred document lookup as unavailable instead of missing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }

      const baseMatch = cache.match.getMockImplementation()!
      let appDocLookups = 0
      cache.match.mockImplementation(async (request: Request) => {
        if (request.url === APP_URL) {
          appDocLookups++
          if (appDocLookups >= 2)
            throw new Error('cache unavailable')
        }
        return baseMatch(request)
      })
      const baseDelete = cache.delete.getMockImplementation()!
      let docDeletes = 0
      cache.delete.mockImplementation(async (request: Request) => {
        if (new URL(request.url).pathname === POINTER_CACHE_PATH)
          await new Promise(resolve => setTimeout(resolve, 1_500))
        else if (request.url === APP_URL)
          docDeletes++
        return baseDelete(request)
      })
      const r2Env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => ({ json: async () => pushed6.entries[0]!.pointer })) },
      }
      const logs: string[] = []
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => logs.push(JSON.stringify(args)))
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const waitUntilPromises: Promise<unknown>[] = []
      const app = new Hono()
      let outcome: unknown
      app.all('*', async (c) => {
        outcome = await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, prewarmOperations())
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        r2Env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(1_100)
      await pending
      expect(outcome).toMatchObject({ cached: 0, error: expect.stringContaining('entry removal still pending') })
      expect(waitUntilPromises.length).toBeGreaterThan(0)

      await vi.advanceTimersByTimeAsync(1_000)
      await Promise.all(waitUntilPromises)
      expect(appDocLookups).toBeGreaterThanOrEqual(2)
      expect(docDeletes).toBe(0)
      expect(logs.some(line => line.includes('cleanup capacity unavailable'))).toBe(true)
      expect(entries.has(APP_URL)).toBe(true)
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('holds prewarm connection slots until timed-out assembly reads settle and reserves a send slot', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()
      const slowApp = 'com.example.slowapp'
      const fastApp = 'com.example.fastapp'
      const bundleNames = ['1.0.0', '1.0.1', '1.0.2']
      await publish(await pluginStateAppKey(slowApp), '1', {
        ...appDoc(bundleNames.map((name, i) => channelRow(i + 1, { id: 970 + i, name })), []),
        app_id: slowApp,
      })
      for (const [i, name] of bundleNames.entries())
        await publish(await pluginStateVersionKey(slowApp, name), '1', { id: 970 + i, owner_org: OWNER, deleted: false })
      await publish(await pluginStateAppKey(fastApp), '1', { ...appDoc([], []), app_id: fastApp })

      const slowKeySet = new Set(await Promise.all(bundleNames.slice(0, 2).map(name => pluginStateVersionKey(slowApp, name))))
      const gatedKeySet = new Set([
        await pluginStateVersionKey(slowApp, bundleNames[2]!),
        await pluginStateAppKey(fastApp),
      ])
      const baseR2Get = euEnv.PLUGIN_STATE_POINTERS.get.getMockImplementation()!
      let inflightReads = 0
      let maxInflightReads = 0
      let gatedStartedDuringHold = false
      let slowHoldFinished = false
      let slowStartedCount = 0
      let releaseSlow!: () => void
      const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve })
      euEnv.PLUGIN_STATE_POINTERS.get.mockImplementation(async (key: string) => {
        inflightReads++
        maxInflightReads = Math.max(maxInflightReads, inflightReads)
        try {
          if (slowKeySet.has(key)) {
            slowStartedCount++
            await slowGate
          }
          else if (gatedKeySet.has(key) && !slowHoldFinished) {
            gatedStartedDuringHold = true
          }
          return await baseR2Get(key)
        }
        finally {
          inflightReads--
        }
      })

      const pullCalls: Array<{ origin: string, appIds: string[] }> = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const decoded = await readPrewarmRequestBody(new Request(String(url), init)) as { app_ids?: string[] }
        const ids = decoded.app_ids ?? []
        pullCalls.push({ origin: new URL(String(url)).origin, appIds: ids })
        return Response.json({ results: ids.map(id => ({ app_id: id, revision: '1', cached: 1 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-slot-hold', set: () => {}, executionCtx: undefined } as any
      const slowPromise = prewarmPluginStateRegions(apiContext, [slowApp])
      await vi.waitFor(() => expect(slowStartedCount).toBe(PUSH_ASSEMBLY_MAX_CONNECTIONS), { timeout: 2_000, interval: 10 })

      // Start an overlapping run sharing `apiContext.req.raw`, then advance past PUSH_READ_TIMEOUT_MS (1,500 ms).
      // Both timed-out assembly reads remain unsettled, yet bundle 1.0.2 and fastApp still wait on
      // PUSH_ASSEMBLY_MAX_CONNECTIONS (2) while regional fallback sends succeed on the reserved third slot.
      const fastPromise = prewarmPluginStateRegions(apiContext, [fastApp])
      await vi.advanceTimersByTimeAsync(1_600)
      expect(maxInflightReads).toBe(PUSH_ASSEMBLY_MAX_CONNECTIONS)
      expect(gatedStartedDuringHold).toBe(false)
      expect(pullCalls.some(call => call.appIds.includes(slowApp))).toBe(true)

      await vi.advanceTimersByTimeAsync(2_600)
      const [slowResults, fastResults] = await Promise.all([slowPromise, fastPromise])
      expect(maxInflightReads).toBe(PUSH_ASSEMBLY_MAX_CONNECTIONS)
      expect(gatedStartedDuringHold).toBe(false)
      const expectedRegions = pluginStatePrewarmTargets(apiContext)
      expect(expectedRegions.length).toBeGreaterThan(0)
      expect(slowResults).toHaveLength(expectedRegions.length)
      expect(fastResults).toHaveLength(expectedRegions.length)
      for (const region of expectedRegions) {
        const origin = new URL(region.url).origin
        expect(pullCalls.some(call => call.origin === origin && call.appIds.includes(slowApp))).toBe(true)
        expect(pullCalls.some(call => call.origin === origin && call.appIds.includes(fastApp))).toBe(true)
        const slowRegionResult = slowResults.find(r => r.region === region.name)
        expect(slowRegionResult).toMatchObject({
          status: 200,
          error: null,
          results: [{ app_id: slowApp, revision: '1', cached: 1 }],
        })
        expect(slowRegionResult?.results[0]?.error).toBeUndefined()
        const fastRegionResult = fastResults.find(r => r.region === region.name)
        expect(fastRegionResult).toMatchObject({
          status: 200,
          error: null,
          results: [{ app_id: fastApp, revision: '1', cached: 1 }],
        })
        expect(fastRegionResult?.results[0]?.error).toBeUndefined()
      }

      slowHoldFinished = true
      releaseSlow()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('keeps deferred fallback cleanup inside ops.max and preserves superseding revisions on retryable stale-doc delete failures', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    runtime.key = 'workerd'
    try {
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      const { cache, entries } = memoryCache()
      const pushed5 = await pushedFixture(APP_ID, '5')
      const pushed6 = await pushedFixture(APP_ID, '6')
      const appOnly5: PushedPluginStateApp = { ...pushed5, entries: [pushed5.entries[0]!] }
      const pointerUrl = await onRegionalHost({}, async (c) => {
        const helper = new CacheHelper(c)
        return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
      })

      // 1. Tight op budget (6 ops: lookup, doc put, pointer put, R2 get+json, pointer delete):
      // deferred doc lookup & delete after timed-out pointer delete must not bypass startOperation.
      const baseDelete = cache.delete.getMockImplementation()!
      let docDeletesAfterPointer = 0
      let trackingPointerTimeout = true
      cache.delete.mockImplementation(async (request: Request) => {
        if (trackingPointerTimeout && new URL(request.url).pathname === POINTER_CACHE_PATH)
          await new Promise(resolve => setTimeout(resolve, 1_500))
        else if (trackingPointerTimeout && request.url === APP_URL)
          docDeletesAfterPointer++
        return baseDelete(request)
      })
      const r2Env = {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => ({ json: async () => pushed6.entries[0]!.pointer })) },
      }
      const opsTight = prewarmOperations(6)
      const waitUntilPromises: Promise<unknown>[] = []
      const logs: string[] = []
      vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => logs.push(JSON.stringify(args)))
      const app = new Hono()
      app.all('*', async (c) => {
        await applyPushedPluginStateApp(c, appOnly5, Date.now() + 1_000, opsTight)
        return c.json({ ok: true })
      })
      const pending = app.request(
        'https://plugin.na.capgo.app/updates',
        { method: 'POST' },
        r2Env,
        { waitUntil: (p: Promise<unknown>) => waitUntilPromises.push(p) } as unknown as ExecutionContext,
      )
      await vi.advanceTimersByTimeAsync(1_100)
      await pending
      await vi.advanceTimersByTimeAsync(1_000)
      await Promise.all(waitUntilPromises)
      expect(opsTight.used).toBe(6)
      expect(docDeletesAfterPointer).toBe(0)
      expect(logs.some(line => line.includes('cleanup capacity unavailable'))).toBe(true)

      // 2. Failed equal-gen stale doc delete must preserve revision '6' in error result and remain retryable.
      vi.useRealTimers()
      trackingPointerTimeout = false
      entries.clear()
      entries.set(APP_URL, {
        body: JSON.stringify({ v: pushed5.entries[0]!.value }),
        headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: '5' }),
      })
      entries.set(pointerUrl, {
        body: JSON.stringify({ p: pushed6.entries[0]!.pointer }),
        headers: new Headers(),
      })
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      cache.delete.mockRejectedValue(new Error('cache delete failed'))
      const failedDeleteOutcome = await onRegionalHost({}, c => applyPushedPluginStateApp(c, appOnly5))
      expect(failedDeleteOutcome).toMatchObject({
        app_id: APP_ID,
        revision: '6',
        cached: 0,
        error: expect.stringContaining('entry not removed'),
      })
      expect(entries.has(APP_URL)).toBe(true)

      // Retrying generation 5 in the same isolate must NOT short-circuit before removing stale rev-5 doc.
      cache.delete.mockImplementation(baseDelete)
      const retriedOutcome = await onRegionalHost({}, c => applyPushedPluginStateApp(c, appOnly5))
      expect(retriedOutcome).toEqual({ app_id: APP_ID, revision: '6', cached: 0, skipped: undefined })
      expect(entries.has(APP_URL)).toBe(false)

      // 3. Recheck right before deleteDocOnly must preserve a concurrent rev-6 replacement doc.
      const freshCache = memoryCache()
      const freshPointerUrl = await onRegionalHost({}, async (c) => {
        const helper = new CacheHelper(c)
        return buildPointerCacheRequest(helper, pushed5.entries[0]!.logicalKey, [pluginStateAppCacheTag(APP_ID)]).url
      })
      freshCache.entries.set(APP_URL, {
        body: JSON.stringify({ v: pushed5.entries[0]!.value }),
        headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: '5' }),
      })
      freshCache.entries.set(freshPointerUrl, {
        body: JSON.stringify({ p: pushed6.entries[0]!.pointer }),
        headers: new Headers(),
      })
      const baseMatch = freshCache.cache.match.getMockImplementation()!
      let replacedDuringPointerCheck = false
      freshCache.cache.match.mockImplementation(async (request: Request) => {
        if (!replacedDuringPointerCheck && new URL(request.url).pathname === POINTER_CACHE_PATH) {
          replacedDuringPointerCheck = true
          freshCache.entries.set(APP_URL, {
            body: JSON.stringify({ v: pushed6.entries[0]!.value }),
            headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: '6' }),
          })
        }
        return baseMatch(request)
      })
      const preservedOutcome = await onRegionalHost({}, c => applyPushedPluginStateApp(c, appOnly5))
      expect(preservedOutcome).toEqual({ app_id: APP_ID, revision: '6', cached: 0, skipped: undefined })
      expect(replacedDuringPointerCheck).toBe(true)
      expect(freshCache.entries.get(APP_URL)?.headers.get(PLUGIN_STATE_CACHE.revisionHeader)).toBe('6')
    }
    finally {
      runtime.key = null
      vi.useRealTimers()
    }
  })

  it('falls back to pull only for apps with oversized version names and when capacity wakes at deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.stubEnv('ENV_NAME', 'capgo_api-prod')
      vi.stubEnv('API_SECRET', 'prewarm-secret')
      vi.stubEnv('PLUGIN_STATE_KV', 'on')
      vi.spyOn(console, 'log').mockImplementation(() => undefined)
      const { env: euEnv, publish } = providers()
      const longApp = 'com.example.longname'
      const okApp = 'com.example.normalpush'
      const longVersion = `1.0.0-${'x'.repeat(255)}`
      await publish(await pluginStateAppKey(longApp), '1', { ...appDoc([channelRow(1, { id: 980, name: longVersion })], []), app_id: longApp })
      await publish(await pluginStateAppKey(okApp), '1', { ...appDoc([], []), app_id: okApp })

      const bodies: Array<{ push?: Array<{ app_id: string }>, app_ids?: string[] }> = []
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const parsed = await readPrewarmRequestBody(new Request(String(url), init)) as { push?: Array<{ app_id: string }>, app_ids?: string[] }
        bodies.push(parsed)
        const ids = parsed.push ? parsed.push.map(item => item.app_id) : (parsed.app_ids ?? [])
        return Response.json({ results: ids.map(id => ({ app_id: id, revision: '1', cached: 1 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const raw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const apiContext = { env: euEnv, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-long-ver', set: () => {}, executionCtx: undefined } as any
      const results = await prewarmPluginStateRegions(apiContext, [longApp, okApp])
      expect(results.every(r => r.status === 200)).toBe(true)
      expect(bodies.some(b => b.push?.length === 1 && b.push[0]!.app_id === okApp)).toBe(true)
      expect(bodies.some(b => Array.isArray(b.app_ids) && b.app_ids.includes(longApp))).toBe(true)

      // Recheck deadline after a capacity wait: releasing capacity right at assemblyEndsAt
      // must fall back the woken batch to pull instead of starting a late push.
      const capA = 'com.example.deadwake1'
      const capB = 'com.example.deadwake2'
      const capWaiter = 'com.example.deadwake3'
      for (const [idx, appId] of [capA, capB, capWaiter].entries()) {
        const versionId = 985 + idx
        await publish(await pluginStateAppKey(appId), '1', {
          ...appDoc([channelRow(1, { id: versionId, name: '1.0.0' })], [versionId]),
          app_id: appId,
        })
        await publish(await pluginStateVersionKey(appId, '1.0.0'), '1', { id: versionId, owner_org: OWNER, deleted: false })
        await publish(pluginStateManifestKey(versionId), '1', {
          f: 1,
          built_at: 1,
          version_id: versionId,
          app_id: appId,
          deleted: false,
          entries: [{ file_name: 'bundle.js', file_hash: makeIncompressiblePayload(5_000_000, (idx + 7) * 51_423), s3_path: 'bundle.js' }],
          sizes: [],
        })
      }

      const latePushApps: string[] = []
      const latePullApps: string[] = []
      let releaseFirst!: () => void
      const holdFirst = new Promise<void>((resolve) => { releaseFirst = resolve })
      const firstOrigin = new URL(PLUGIN_REGIONS[0]!.url).origin
      let heldOnce = false
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const parsed = await readPrewarmRequestBody(new Request(String(url), init)) as { push?: Array<{ app_id: string }>, app_ids?: string[] }
        if (parsed.push) {
          const ids = parsed.push.map(item => item.app_id)
          latePushApps.push(...ids)
          if (!heldOnce && new URL(String(url)).origin === firstOrigin && ids.includes(capA)) {
            heldOnce = true
            await holdFirst
          }
          return Response.json({ results: ids.map(id => ({ app_id: id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
        }
        const ids = parsed.app_ids ?? []
        latePullApps.push(...ids)
        return Response.json({ results: ids.map(id => ({ app_id: id, revision: '1', cached: 3 })) }, { headers: { 'cf-placement': 'remote-CMH' } })
      }))

      const rawLate = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
      const lateContext = { env: euEnv, req: { url: rawLate.url, raw: rawLate, header: () => undefined }, get: () => 'req-deadwake', set: () => {}, executionCtx: undefined } as any
      const run1 = prewarmPluginStateRegions(lateContext, [capA, capB])
      await vi.waitFor(() => {
        expect(heldOnce).toBe(true)
        expect(latePushApps.filter(id => id === capB).length).toBeGreaterThanOrEqual(PLUGIN_REGIONS.length - 1)
        expect(pushInflightBytesForTests(lateContext)).toBeGreaterThan(MAX_PUSH_PREWARM_COMPRESSED_BYTES)
      }, { timeout: 5_000, interval: 10 })

      // Wait until capWaiter finishes all 9 assembly reads + gzip and parks in reserveInflightBytes
      // (wait timer > 1_500 ms and <= 4_000 ms), then advance Date.now() to assemblyEndsAt before waking.
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      setTimeoutSpy.mockClear()
      const run2 = prewarmPluginStateRegions(lateContext, [capWaiter])
      const tAfterStart = Date.now()
      await vi.waitFor(() => {
        const readTimers = setTimeoutSpy.mock.calls.filter(([, ms]) => ms === 1_500).length
        expect(readTimers).toBeGreaterThanOrEqual(9)
        const lastReadIdx = setTimeoutSpy.mock.calls.map(([, ms]) => ms).lastIndexOf(1_500)
        const reserveWait = setTimeoutSpy.mock.calls.slice(lastReadIdx + 1).some(([, ms]) => typeof ms === 'number' && ms > 1_500 && ms <= 4_000)
        expect(reserveWait).toBe(true)
      }, { timeout: 5_000, interval: 10 })
      setTimeoutSpy.mockRestore()

      vi.setSystemTime(tAfterStart + 4_000)
      releaseFirst()
      const [res1, res2] = await Promise.all([run1, run2])
      expect(res1.every(r => r.status === 200)).toBe(true)
      expect(res2.every(r => r.status === 200)).toBe(true)
      expect(latePushApps).not.toContain(capWaiter)
      expect(latePullApps).toContain(capWaiter)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
