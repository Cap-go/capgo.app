import type { KVNamespace } from '@cloudflare/workers-types'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CacheHelper, canonicalCacheHostname } from '../supabase/functions/_backend/plugin_runtime/utils/cache.ts'
import { MEMORY_ESTIMATED_HEAP_MULTIPLIER, MEMORY_MAX_BYTES, MEMORY_MAX_DOCUMENT_BYTES, PLUGIN_STATE_CACHE, resetPluginStateMemory, startPluginStateRequest } from '../supabase/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { PluginStateMiss } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateRegistry.ts'
import { buildPointerCacheRequest, LATE_READ_TIMEOUT_MS, NON_EU_R2_POINTER_TIMEOUT_MS, POINTER_CACHE_PATH, R2_POINTER_TIMEOUT_MS, r2PointerTimeoutMs, readPublishedPluginState, startPluginStateReadMetrics } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateStore.ts'
import { pluginStateAppCacheTag } from '../supabase/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'

const KEY = 'ps1:a:com.example.publication'

const isPointerUrl = (url: string) => new URL(url).pathname === POINTER_CACHE_PATH

/** Shared Cache API stand-in that tracks document and pointer entries separately. */
function memoryCache() {
  const entries = new Map<string, { body: string, headers: Headers }>()
  const put = vi.fn(async (request: Request, response: Response) => { entries.set(request.url, { body: await response.text(), headers: new Headers(response.headers) }) })
  const del = vi.fn(async (request: Request) => entries.delete(request.url))
  return {
    entries,
    match: async (request: Request) => {
      const entry = entries.get(request.url)
      return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
    },
    put,
    delete: del,
    revisions: () => [...entries.entries()].filter(([url]) => !isPointerUrl(url)).map(([, entry]) => entry.headers.get('X-Plugin-State-Revision')),
    docPuts: () => put.mock.calls.filter(([request]) => !isPointerUrl((request as Request).url)),
    pointerPuts: () => put.mock.calls.filter(([request]) => isPointerUrl((request as Request).url)),
    docDeletes: () => del.mock.calls.filter(([request]) => !isPointerUrl((request as Request).url)),
    pointerDeletes: () => del.mock.calls.filter(([request]) => isPointerUrl((request as Request).url)),
    purgeTag: (tag: string) => {
      for (const [url, entry] of entries) {
        const tags = (entry.headers.get('Cache-Tag') ?? '').split(',').map(value => value.trim())
        if (tags.includes(tag))
          entries.delete(url)
      }
    },
  }
}

/** `plugin_state_refill` lines, rebuilt from the key/value console arguments of cloudlog. */
function refillLogs(log: { mock: { calls: unknown[][] } }) {
  return log.mock.calls
    .filter(call => call.includes('plugin_state_refill'))
    .map((call) => {
      const entry: Record<string, unknown> = {}
      for (let i = 0; i + 1 < call.length; i += 2)
        entry[String(call[i])] = call[i + 1]
      return entry
    })
}

beforeEach(() => {
  // crypto.subtle settles on the real event loop, outside fake timers, so on a
  // busy CI runner the fake clock can move on before a key hash finishes (a
  // measured 300 ms read came out as 500 ms). Hash synchronously instead: the
  // same digest, settled within the awaited microtasks.
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    const name = (typeof algorithm === 'string' ? algorithm : algorithm.name).toLowerCase().replace('-', '')
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    const digest = createHash(name).update(Buffer.from(bytes)).digest()
    return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength) as ArrayBuffer
  })
})

afterEach(() => {
  resetPluginStateMemory()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('published plugin state reader', () => {
  it('cancels a stalled cached body and reads the current publication instead', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers()
    const appId = 'com.example.cached-body-deadline'
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '2')
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const cached = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"v":')) },
      cancel,
    }), { headers: { 'X-Plugin-State-Revision': '1' } })
    vi.stubGlobal('caches', { open: async () => ({ match: async () => cached, put: vi.fn() }) })
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, built_at: 2, exists: false }))
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ builtAt: session?.doc.built_at })
    })
    const response = app.request('/', undefined, {
      PLUGIN_STATE: { get: getValue },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: key }) }) },
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(await (await response).json()).toEqual({ builtAt: 2 })
    expect(cancel).toHaveBeenCalledOnce()
    expect(getValue).toHaveBeenCalledOnce()
    expect(cached.body?.locked).toBe(false)
  })

  it('decodes a cached body split across UTF-8 character boundaries', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    const appId = 'com.example.cached-utf8'
    const body = new TextEncoder().encode(JSON.stringify({ v: { f: 1, app_id: appId, built_at: 1, exists: false, note: 'é' } }))
    const split = body.indexOf(0xC3) + 1
    vi.stubGlobal('caches', { open: async () => ({ match: async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(body.slice(0, split))
        controller.enqueue(body.slice(split))
        controller.close()
      },
    })) }) })
    const getValue = vi.fn()
    const app = new Hono()
    app.get('/', async (c) => c.json({ exists: (await startPluginStateRequest(c, appId, 'device'))?.exists }))
    expect(await (await app.request('/', undefined, { PLUGIN_STATE: { get: getValue } })).json()).toEqual({ exists: false })
    expect(getValue).not.toHaveBeenCalled()
  })

  it('does not await stalled body cancellation when reusing parsed memory', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const appId = 'com.example.cached-memory-cancel'
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '1')
    const doc = { f: 1, app_id: appId, built_at: 1, exists: false }
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    let cached = false
    vi.stubGlobal('caches', { open: async () => ({
      match: async () => cached ? new Response(new ReadableStream({ cancel }), { headers: { 'X-Plugin-State-Revision': '1' } }) : undefined,
      put: async () => { cached = true },
    }) })
    const getValue = vi.fn(async () => doc)
    const bindings = {
      PLUGIN_STATE: { get: getValue },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '1', kvKey: key }) }) },
    }
    const app = new Hono()
    app.get('/', async c => c.json({ exists: (await startPluginStateRequest(c, appId, 'device'))?.exists }))
    expect(await (await app.request('/', undefined, bindings)).json()).toEqual({ exists: false })
    vi.useFakeTimers()
    const response = Promise.race([
      app.request('/', undefined, bindings),
      new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('memory reuse stalled')), 1000)),
    ])
    await vi.advanceTimersByTimeAsync(1000)
    expect(await (await response).json()).toEqual({ exists: false })
    expect(cancel).toHaveBeenCalledOnce()
    expect(getValue).toHaveBeenCalledOnce()
  })

  it.each(['true', 'false'])('falls back for cold and cached unpublished apps with authoritative mode %s', async (authoritative) => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', authoritative)
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, { body: string, headers: Headers }>()
    const cache = {
      match: async (request: Request) => {
        const entry = entries.get(request.url)
        return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
      },
      put: vi.fn(async (request: Request, response: Response) => { entries.set(request.url, { body: await response.text(), headers: response.headers }) }),
    }
    vi.stubGlobal('caches', { open: async () => cache })
    const getPointer = vi.fn(async () => null)
    const getValue = vi.fn()
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, 'com.example.unpublished', 'device')
      return c.json({ source: session ? 'kv' : 'db', exists: session?.exists ?? null })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    for (const resetMemory of [false, false, true]) {
      if (resetMemory)
        resetPluginStateMemory()
      const response = await app.request('/', undefined, bindings)
      expect(await response.json()).toEqual({ source: 'db', exists: null })
      expect(response.headers.get('X-Plugin-State')).toBe('miss')
    }
    // The cold read, then the check after caching the miss; later requests read the cache.
    expect(getPointer).toHaveBeenCalledTimes(2)
    expect(getValue).not.toHaveBeenCalled()
    // Stores both the document miss and the pointer miss once.
    expect(cache.put).toHaveBeenCalledTimes(2)
  })

  it.each(['true', 'false'])('preserves cold and cached deletion-pointer behavior with authoritative mode %s', async (authoritative) => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', authoritative)
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, { body: string, headers: Headers }>()
    const cache = {
      match: async (request: Request) => {
        const entry = entries.get(request.url)
        return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
      },
      put: async (request: Request, response: Response) => { entries.set(request.url, { body: await response.text(), headers: response.headers }) },
    }
    vi.stubGlobal('caches', { open: async () => cache })
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: null }) }))
    const getValue = vi.fn()
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, 'com.example.deleted-pointer', 'device')
      return c.json({ source: session ? 'kv' : 'db', exists: session?.exists ?? null })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    for (const resetMemory of [false, false, true]) {
      if (resetMemory)
        resetPluginStateMemory()
      const response = await app.request('/', undefined, bindings)
      expect(await response.json()).toEqual(authoritative === 'true' ? { source: 'kv', exists: false } : { source: 'db', exists: null })
      expect(response.headers.get('X-Plugin-State')).toBe(authoritative === 'true' ? null : 'miss')
    }
    // The cold read, then the check after caching the deletion; later requests read the cache.
    expect(getPointer).toHaveBeenCalledTimes(2)
    expect(getValue).not.toHaveBeenCalled()
  })

  it('falls back on a stalled R2 read and discards an object arriving after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const pendingObject = Promise.withResolvers<{ json: ReturnType<typeof vi.fn>, body: { cancel: ReturnType<typeof vi.fn> } }>()
    const observedMetrics = Promise.withResolvers<ReturnType<typeof startPluginStateReadMetrics>>()
    const get = vi.fn()
    const json = vi.fn()
    const cancel = vi.fn(async () => undefined)
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      observedMetrics.resolve(metrics)
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json(metrics)
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: () => pendingObject.promise },
    })
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect(await (await request).json()).toMatchObject({
      r2_pointer_reads: 1, r2_pointer_timeouts: 1, kv_value_reads: 0,
      r2_pointer_headers_timeouts: 1, r2_pointer_body_timeouts: 0,
      r2_pointer_headers_ms: R2_POINTER_TIMEOUT_MS, r2_pointer_body_ms: 0,
      r2_pointer_first_failure: 'headers_timeout',
    })
    const metrics = await observedMetrics.promise
    const frozen = structuredClone(metrics)
    pendingObject.resolve({ json, body: { cancel } })
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
    expect(json).not.toHaveBeenCalled()
    expect(metrics).toEqual(frozen)
    expect(get).not.toHaveBeenCalled()
  })

  it('shares the original deadline with body decoding and freezes late-body diagnostics', async () => {
    const key = await pluginStateImmutableKey(KEY, '2')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const pendingBody = Promise.withResolvers<unknown>()
    const observedMetrics = Promise.withResolvers<ReturnType<typeof startPluginStateReadMetrics>>()
    const get = vi.fn()
    const cancel = vi.fn(async () => undefined)
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      observedMetrics.resolve(metrics)
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json(metrics)
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, 15))
        return { json: () => pendingBody.promise, body: { cancel } }
      } },
    })
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect(await (await request).json()).toMatchObject({
      r2_pointer_reads: 1, r2_pointer_timeouts: 1, kv_value_reads: 0,
      r2_pointer_headers_timeouts: 0, r2_pointer_body_timeouts: 1,
      r2_pointer_headers_ms: 15, r2_pointer_body_ms: R2_POINTER_TIMEOUT_MS - 15,
      r2_pointer_ms: R2_POINTER_TIMEOUT_MS, r2_pointer_first_failure: 'body_timeout',
    })
    const metrics = await observedMetrics.promise
    const frozen = structuredClone(metrics)
    pendingBody.resolve({ f: 1, generation: '2', kvKey: key })
    await vi.advanceTimersByTimeAsync(100)
    expect(metrics).toEqual(frozen)
    expect(cancel).toHaveBeenCalledOnce()
    expect(get).not.toHaveBeenCalled()
  })

  it('bounds stalled KV values and caches the late value for the next request', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const pending = Promise.withResolvers<unknown>()
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.kvdeadline'
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '2')
    const getValue = vi.fn(() => pending.promise)
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: key }) }))
    const app = new Hono()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ fallback: session === null, metrics })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    const response = await app.request('/', undefined, bindings)
    expect(response.headers.get('X-Plugin-State')).toBe('cold')
    expect(await response.json()).toMatchObject({ fallback: true, metrics: { r2_pointer_reads: 1, kv_value_reads: 1, kv_value_timeouts: 1 } })
    expect(cache.put).not.toHaveBeenCalled()
    pending.resolve({ f: 1, app_id: appId, exists: false, built_at: Date.now() })
    await vi.waitFor(() => expect(cache.docPuts()).toHaveLength(1))
    expect(cache.pointerPuts()).toHaveLength(1)
    expect(cache.revisions()).toEqual(['2'])
    const warm = await app.request('/', undefined, bindings)
    expect(warm.headers.get('X-Plugin-State')).toBeNull()
    expect(await warm.json()).toMatchObject({ fallback: false, metrics: { r2_pointer_reads: 0, kv_value_reads: 0 } })
    // The request's read, then the check after the refill's write (outside request metrics).
    expect(getPointer).toHaveBeenCalledTimes(2)
    expect(getValue).toHaveBeenCalledOnce()
  })

  it('refills a late pointer in the background and sends concurrent cold requests straight to the replica', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.late-pointer'
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '3')
    const pointer = Promise.withResolvers<{ json: () => Promise<unknown> }>()
    const getPointer = vi.fn(() => pointer.promise)
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, exists: false, built_at: 3 }))
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db' })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    const first = app.request('/', undefined, bindings)
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    const cold = await first
    expect(await cold.json()).toEqual({ source: 'db' })
    expect(cold.headers.get('X-Plugin-State')).toBe('cold')
    // No timer advance: the concurrent request does not wait for its own deadline.
    const concurrent = await app.request('/', undefined, bindings)
    expect(await concurrent.json()).toEqual({ source: 'db' })
    expect(concurrent.headers.get('X-Plugin-State')).toBe('cold')
    expect(getPointer).toHaveBeenCalledOnce()
    pointer.resolve({ json: async () => ({ f: 1, generation: '3', kvKey: key }) })
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(cache.docPuts()).toHaveLength(1))
    expect(cache.pointerPuts()).toHaveLength(1)
    expect(getValue).toHaveBeenCalledExactlyOnceWith(key, { type: 'json', cacheTtl: 30 })
    const warm = await app.request('/', undefined, bindings)
    expect(await warm.json()).toEqual({ source: 'kv' })
    // The late read, then the check after the refill's write.
    expect(getPointer).toHaveBeenCalledTimes(2)
  })

  it('logs a failed refill with its full read time and retries it on the next cold request', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const appId = 'com.example.failed-refill'
    const getPointer = vi.fn(() => new Promise<never>(() => {}))
    const app = new Hono()
    app.get('/', async (c) => {
      startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db' })
    })
    const bindings = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    const first = app.request('/', undefined, bindings)
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + LATE_READ_TIMEOUT_MS + 1)
    expect((await first).headers.get('X-Plugin-State')).toBe('cold')
    await vi.waitFor(() => expect(refillLogs(log)).toHaveLength(1))
    expect(refillLogs(log)[0]).toMatchObject({ outcome: 'failed', duration_ms: R2_POINTER_TIMEOUT_MS + LATE_READ_TIMEOUT_MS })
    expect(cache.put).not.toHaveBeenCalled()
    const retry = app.request('/', undefined, bindings)
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect((await retry).headers.get('X-Plugin-State')).toBe('cold')
    expect(getPointer).toHaveBeenCalledTimes(2)
  })

  it('logs the provider read time of a cached refill without the cache write', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const cache = memoryCache()
    const put = cache.put.getMockImplementation()!
    cache.put.mockImplementation(async (request, response) => {
      await new Promise(resolve => setTimeout(resolve, 150))
      await put(request, response)
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const appId = 'com.example.timed-refill'
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '4')
    const app = new Hono()
    app.get('/', async (c) => {
      startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db' })
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get: async () => ({ f: 1, app_id: appId, exists: false, built_at: 4 }) },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
        return { json: async () => ({ f: 1, generation: '4', kvKey: key }) }
      } },
    })
    await vi.advanceTimersByTimeAsync(300)
    expect((await request).headers.get('X-Plugin-State')).toBe('cold')
    await vi.advanceTimersByTimeAsync(150)
    await vi.waitFor(() => expect(refillLogs(log)).toHaveLength(1))
    expect(cache.docPuts()).toHaveLength(1)
    expect(cache.pointerPuts()).toHaveLength(1)
    expect(refillLogs(log)[0]).toMatchObject({ outcome: 'cached', duration_ms: 300 })
  })

  it('logs a refill whose cache write did not land as not_cached', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const cache = memoryCache()
    cache.put.mockRejectedValue(new Error('cache unavailable'))
    vi.stubGlobal('caches', { open: async () => cache })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const appId = 'com.example.refill-not-cached'
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '7')
    const app = new Hono()
    app.get('/', async (c) => {
      startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db' })
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get: async () => ({ f: 1, app_id: appId, exists: false, built_at: 7 }) },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, 100))
        return { json: async () => ({ f: 1, generation: '7', kvKey: key }) }
      } },
    })
    await vi.advanceTimersByTimeAsync(100)
    expect((await request).headers.get('X-Plugin-State')).toBe('cold')
    await vi.waitFor(() => expect(refillLogs(log)).toHaveLength(1))
    expect(refillLogs(log)[0]).toMatchObject({ outcome: 'not_cached', duration_ms: 100 })
  })

  it.each([
    { putMs: 600, outcome: 'cached', stored: true },
    { putMs: Number.POSITIVE_INFINITY, outcome: 'write_pending', stored: false },
  ])('waits for a slow refill write instead of the request write timeout ($outcome)', async ({ putMs, outcome, stored }) => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const cache = memoryCache()
    const put = cache.put.getMockImplementation()!
    // Slower than the 200 ms request write timeout.
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      await new Promise(resolve => Number.isFinite(putMs) && setTimeout(resolve, putMs))
      await put(request, response)
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const appId = `com.example.slow-write-${outcome}`
    const key = await pluginStateImmutableKey(await pluginStateAppKey(appId), '8')
    const app = new Hono()
    app.get('/', async (c) => {
      startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db' })
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get: async () => ({ f: 1, app_id: appId, exists: false, built_at: 8 }) },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, 100))
        return { json: async () => ({ f: 1, generation: '8', kvKey: key }) }
      } },
    })
    await vi.advanceTimersByTimeAsync(100)
    expect((await request).headers.get('X-Plugin-State')).toBe('cold')
    await vi.advanceTimersByTimeAsync(LATE_READ_TIMEOUT_MS + 100)
    await vi.waitFor(() => expect(refillLogs(log)).toHaveLength(1))
    expect(refillLogs(log)[0]).toMatchObject({ outcome })
    expect(cache.revisions().length).toBe(stored ? 1 : 0)
  })

  it('records R2 and KV operations separately for sampled requests', async () => {
    const current = await pluginStateImmutableKey(KEY, '2')
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)
      return c.json(metrics)
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get: async () => ({ value: 'new' }) },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: current }) }) },
    })
    expect(await response.json()).toMatchObject({ r2_pointer_reads: 1, r2_pointer_timeouts: 0, kv_value_reads: 1, r2_pointer_ms: expect.any(Number), kv_value_ms: expect.any(Number) })
  })

  it('replaces parsed memory when a new generation shares the same build timestamp', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, { body: string, headers: Headers }>()
    const cache = {
      match: async (request: Request) => {
        const entry = entries.get(request.url)
        return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
      },
      put: async (request: Request, response: Response) => { entries.set(request.url, { body: await response.text(), headers: new Headers(response.headers) }) },
    }
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.revision'
    const builtAt = Date.now()
    const doc = {
      f: 1, app_id: appId, built_at: builtAt, exists: true,
      owner: { owner_org: '00000000-0000-4000-8000-000000000001', block_provider_infra_requests: false },
      plan: { has_credits: false, customer_id: null, stripe: null }, channels: [], overrides: {},
    }
    const immutableKey = await pluginStateImmutableKey(await pluginStateAppKey(appId), '1')
    const get = vi.fn(async () => doc)
    const env = {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '1', kvKey: immutableKey }) }) },
    }
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ blocked: session?.doc.owner?.block_provider_infra_requests })
    })
    expect(await (await app.request('/', undefined, env)).json()).toEqual({ blocked: false })
    const docUrls = [...entries.keys()].filter(url => !isPointerUrl(url))
    expect(docUrls).toHaveLength(1)
    const url = docUrls[0]
    // Another isolate refills the shared cache after a purge. Its document
    // has the same timestamp but a distinct publication generation.
    entries.set(url, {
      body: JSON.stringify({ v: { ...doc, owner: { ...doc.owner, block_provider_infra_requests: true } } }),
      headers: new Headers({ 'X-Plugin-State-Revision': '2', 'X-Plugin-State-Built-At': String(builtAt) }),
    })
    expect(await (await app.request('/', undefined, env)).json()).toEqual({ blocked: true })
    expect(await (await app.request('/', undefined, env)).json()).toEqual({ blocked: true })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('reads only the immutable generation selected by R2', async () => {
    const current = await pluginStateImmutableKey(KEY, '2')
    const get = vi.fn(async () => ({ value: 'new' }))
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async c => c.json({ value: await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY) }))
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: current }) }) },
    })
    expect(await response.json()).toEqual({ value: { value: { value: 'new' }, revision: '2' } })
    expect(get).toHaveBeenCalledExactlyOnceWith(current, { type: 'json', cacheTtl: 30 })
  })

  it.each([false, true])('does not query KV for an absent or deleted pointer (%s)', async (deleted) => {
    const get = vi.fn()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async c => c.json({ value: await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY) }))
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => deleted ? { json: async () => ({ f: 1, generation: '2', kvKey: null }) } : null },
    })
    expect(await response.json()).toEqual({ value: { value: null, revision: deleted ? '2' : null } })
    expect(get).not.toHaveBeenCalled()
  })

  it('falls back while the selected immutable value is not visible in KV', async () => {
    const current = await pluginStateImmutableKey(KEY, '2')
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json({ done: true })
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get: async () => null },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: current }) }) },
    })
    expect(response.status).toBe(200)
  })

  it('rejects a pointer referencing another logical key', async () => {
    const other = await pluginStateImmutableKey('ps1:a:com.example.other', '2')
    const get = vi.fn()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json(metrics)
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: other }) }) },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ r2_pointer_first_failure: 'invalid_pointer', kv_value_reads: 0 })
    expect(get).not.toHaveBeenCalled()
  })
})

describe('cache fill publication check', () => {
  async function fixture(appId: string) {
    const appKey = await pluginStateAppKey(appId)
    const kvKeys: Record<string, string> = { 1: await pluginStateImmutableKey(appKey, '1'), 2: await pluginStateImmutableKey(appKey, '2') }
    const pointer = (generation: string | null) => generation === null ? null : { json: async () => ({ f: 1, generation, kvKey: kvKeys[generation] }) }
    const getValue = vi.fn(async (kvKey: string) => ({ f: 1, app_id: appId, exists: false, built_at: kvKey === kvKeys[2] ? 2 : 1 }))
    const app = new Hono()
    app.get('/', async (c) => {
      startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db' })
    })
    return { pointer, getValue, app }
  }

  it('keeps a fill for one day while the pointer still publishes its generation', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const { pointer, getValue, app } = await fixture('com.example.current-fill')
    const getPointer = vi.fn(async () => pointer('1'))
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    await app.request('/', undefined, bindings)
    const [, stored] = cache.put.mock.calls[0] as unknown as [Request, Response]
    expect(stored.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
    expect(getPointer).toHaveBeenCalledTimes(2)
    expect(cache.delete).not.toHaveBeenCalled()
    expect(cache.revisions()).toEqual(['1'])
  })

  it('removes a fill that a publication superseded before its check, so the next request reads the new one', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const { pointer, getValue, app } = await fixture('com.example.raced-fill')
    // The publication of generation 2 lands right after the first read.
    const getPointer = vi.fn().mockResolvedValueOnce(pointer('1')).mockResolvedValue(pointer('2'))
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    await app.request('/', undefined, bindings)
    expect(cache.docDeletes()).toHaveLength(1)
    expect(cache.pointerDeletes()).toHaveLength(1)
    expect(cache.revisions()).toEqual([])
    await app.request('/', undefined, bindings)
    expect(cache.revisions()).toEqual(['2'])
    expect(getValue).toHaveBeenCalledTimes(2)
    expect(cache.docDeletes()).toHaveLength(1)
    expect(cache.pointerDeletes()).toHaveLength(1)
  })

  it('removes a cached miss once the key is published', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const { pointer, getValue, app } = await fixture('com.example.raced-miss')
    const getPointer = vi.fn().mockResolvedValueOnce(pointer(null)).mockResolvedValue(pointer('1'))
    const response = await app.request('/', undefined, { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } })
    expect(response.headers.get('X-Plugin-State')).toBe('miss')
    expect(cache.docPuts()).toHaveLength(1)
    expect(cache.pointerPuts()).toHaveLength(1)
    expect(cache.docDeletes()).toHaveLength(1)
    expect(cache.pointerDeletes()).toHaveLength(1)
    expect(cache.revisions()).toEqual([])
    expect(cache.entries.size).toBe(0)
  })

  it('removes a fill whose check cannot read the pointer, without failing the request', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const { pointer, getValue, app } = await fixture('com.example.unchecked-fill')
    const getPointer = vi.fn().mockResolvedValueOnce(pointer('1')).mockRejectedValue(new Error('R2 unavailable'))
    const response = await app.request('/', undefined, { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } })
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Plugin-State')).toBeNull()
    expect(cache.docDeletes()).toHaveLength(1)
    expect(cache.pointerDeletes()).toHaveLength(1)
    expect(cache.revisions()).toEqual([])
    expect(cache.entries.size).toBe(0)
  })

  it('retries a failed removal of a superseded fill', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const cache = memoryCache()
    const remove = cache.delete.getMockImplementation()!
    cache.delete.mockRejectedValueOnce(new Error('cache busy')).mockImplementation(remove)
    vi.stubGlobal('caches', { open: async () => cache })
    const { pointer, getValue, app } = await fixture('com.example.retried-removal')
    const getPointer = vi.fn().mockResolvedValueOnce(pointer('1')).mockResolvedValue(pointer('2'))
    await app.request('/', undefined, { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } })
    // Pointer delete retried once (2 calls), then doc delete succeeded (1 call).
    expect(cache.pointerDeletes()).toHaveLength(2)
    expect(cache.docDeletes()).toHaveLength(1)
    expect(cache.revisions()).toEqual([])
    expect(cache.entries.size).toBe(0)
  })

  it('reports a superseded fill it cannot remove as stale, with an error, after bounded attempts', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const cache = memoryCache()
    cache.delete.mockRejectedValue(new Error('cache unavailable'))
    vi.stubGlobal('caches', { open: async () => cache })
    const { pointer, getValue, app } = await fixture('com.example.stuck-fill')
    const getPointer = vi.fn().mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
      return pointer('1')
    }).mockImplementation(async () => pointer('2'))
    const request = app.request('/', undefined, { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } })
    await vi.advanceTimersByTimeAsync(100)
    expect((await request).headers.get('X-Plugin-State')).toBe('cold')
    await vi.waitFor(() => expect(refillLogs(log)).toHaveLength(1))
    expect(refillLogs(log)[0]).toMatchObject({ outcome: 'stale' })
    expect(cache.pointerDeletes()).toHaveLength(3)
    expect(cache.docDeletes()).toHaveLength(3)
    expect(cache.revisions()).toEqual(['1'])
    expect(errors.mock.calls.flat()).toContain('plugin state cache entry not removed after its publication check')
    expect(errors.mock.calls.flat()).toContain('plugin state pointer cache entry not removed after its publication check')
  })

  it('logs a late refill that a publication superseded', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { pointer, getValue, app } = await fixture('com.example.raced-refill')
    // The read misses its deadline; generation 2 is published before the refill's check.
    const getPointer = vi.fn().mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 100))
      return pointer('1')
    }).mockImplementation(async () => pointer('2'))
    const request = app.request('/', undefined, { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } })
    await vi.advanceTimersByTimeAsync(100)
    expect((await request).headers.get('X-Plugin-State')).toBe('cold')
    await vi.waitFor(() => expect(refillLogs(log)).toHaveLength(1))
    expect(refillLogs(log)[0]).toMatchObject({ outcome: 'superseded' })
    expect(cache.revisions()).toEqual([])
  })
})

describe('sampled pointer phase diagnostics', () => {
  it('measures successful headers and body separately without changing the value', async () => {
    const key = await pluginStateImmutableKey(KEY, '2')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const get = vi.fn(async () => ({ value: 'new' }))
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      const result = await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)
      return c.json({ value: result.value, metrics })
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, 7))
        return { json: async () => {
          await new Promise(resolve => setTimeout(resolve, 9))
          return { f: 1, generation: '2', kvKey: key }
        } }
      } },
    })
    await vi.advanceTimersByTimeAsync(16)
    expect(await (await request).json()).toMatchObject({ value: { value: 'new' }, metrics: {
      r2_pointer_reads: 1, r2_pointer_headers_ms: 7, r2_pointer_body_ms: 9, r2_pointer_ms: 16,
      r2_pointer_headers_timeouts: 0, r2_pointer_body_timeouts: 0, r2_pointer_first_failure: 'none', kv_value_reads: 1,
    } })
    expect(get).toHaveBeenCalledExactlyOnceWith(key, { type: 'json', cacheTtl: 30 })
  })

  it.each(['headers', 'body'])('preserves a %s error while emitting only a bounded category', async (stage) => {
    const failure = new Error('private-error-message-sentinel')
    const get = vi.fn()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toBe(failure)
      return c.json(metrics)
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => {
        if (stage === 'headers')
          throw failure
        return { json: async () => { throw failure } }
      } },
    })
    const metrics = await response.json()
    expect(metrics).toMatchObject({ r2_pointer_reads: 1, r2_pointer_timeouts: 0, kv_value_reads: 0, r2_pointer_first_failure: stage === 'headers' ? 'headers_error' : 'body_error' })
    expect(JSON.stringify(metrics)).not.toContain('private-error-message-sentinel')
    expect(get).not.toHaveBeenCalled()
  })

  it('classifies invalid pointer data without logging its contents', async () => {
    const get = vi.fn()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toThrow('Invalid plugin state publication pointer')
      return c.json(metrics)
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 0, kvKey: 'private-pointer-key-sentinel' }) }) },
    })
    const metrics = await response.json()
    expect(metrics).toMatchObject({ r2_pointer_first_failure: 'invalid_pointer', kv_value_reads: 0 })
    expect(JSON.stringify(metrics)).not.toContain('private-pointer-key-sentinel')
    expect(get).not.toHaveBeenCalled()
  })

  it('aggregates operations while retaining the first failure category', async () => {
    let reads = 0
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      for (let i = 0; i < 2; i++)
        await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)).rejects.toBeInstanceOf(Error)
      return c.json(metrics)
    })
    const response = await app.request('/', undefined, {
      PLUGIN_STATE: { get: vi.fn() },
      PLUGIN_STATE_POINTERS: { get: async () => {
        if (reads++ === 0)
          throw new Error('first-private-error-sentinel')
        return { json: async () => { throw new Error('second-private-error-sentinel') } }
      } },
    })
    const metrics = await response.json()
    expect(metrics).toMatchObject({ r2_pointer_reads: 2, kv_value_reads: 0, r2_pointer_first_failure: 'headers_error' })
    expect(JSON.stringify(metrics)).not.toContain('private-error-sentinel')
    expect(metrics).toEqual({
      r2_pointer_reads: 2, r2_pointer_cache_hits: 0, r2_pointer_ms: expect.any(Number), r2_pointer_timeouts: 0,
      r2_pointer_headers_ms: expect.any(Number), r2_pointer_body_ms: expect.any(Number),
      r2_pointer_headers_timeouts: 0, r2_pointer_body_timeouts: 0, r2_pointer_first_failure: 'headers_error',
      kv_value_reads: 0, kv_value_ms: 0, kv_value_timeouts: 0,
    })
  })

  it('finishes a late pointer under the background budget without touching request diagnostics', async () => {
    const key = await pluginStateImmutableKey(KEY, '2')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const pendingObject = Promise.withResolvers<{ json: () => Promise<unknown> }>()
    const late = Promise.withResolvers<{ publication: Promise<unknown>, sampledSince: number | null }>()
    const get = vi.fn(async () => ({ value: 'late' }))
    const observedMetrics = Promise.withResolvers<ReturnType<typeof startPluginStateReadMetrics>>()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      observedMetrics.resolve(metrics)
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY, (publication, sampledSince) => late.resolve({ publication, sampledSince }))).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json(metrics)
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: () => pendingObject.promise },
    })
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect(await (await request).json()).toMatchObject({ r2_pointer_reads: 1, r2_pointer_timeouts: 1, r2_pointer_first_failure: 'headers_timeout', kv_value_reads: 0 })
    const metrics = await observedMetrics.promise
    const frozen = structuredClone(metrics)
    const { publication, sampledSince } = await late.promise
    expect(sampledSince).toEqual(expect.any(Number))
    pendingObject.resolve({ json: async () => ({ f: 1, generation: '2', kvKey: key }) })
    expect(await publication).toEqual({ value: { value: 'late' }, revision: '2' })
    expect(get).toHaveBeenCalledExactlyOnceWith(key, { type: 'json', cacheTtl: 30 })
    // The late pointer body and KV read finished without touching the request's counters.
    expect(metrics).toEqual(frozen)
  })

  it('caches a late refill of a miss for the document TTL', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const pointer = Promise.withResolvers<null>()
    const app = new Hono()
    app.get('/', async c => c.json({ source: (await startPluginStateRequest(c, 'com.example.late-miss', 'device')) ? 'kv' : 'db' }))
    const request = app.request('/', undefined, { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: () => pointer.promise } })
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect((await request).headers.get('X-Plugin-State')).toBe('cold')
    // No pointer: a miss, refilled after the request fell back.
    pointer.resolve(null)
    await vi.advanceTimersByTimeAsync(0)
    await vi.waitFor(() => expect(cache.docPuts()).toHaveLength(1))
    expect(cache.pointerPuts()).toHaveLength(1)
    const [, stored] = cache.docPuts()[0] as unknown as [Request, Response]
    // Misses live as long as documents: the next publication purges both.
    expect(stored.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
  })

  it('cancels a late pointer body that exceeds the background budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const cancel = vi.fn(async () => undefined)
    // Wrapped: resolving with the promise itself would adopt its state.
    const late = Promise.withResolvers<{ publication: Promise<unknown> }>()
    const get = vi.fn()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY, publication => late.resolve({ publication }))).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json({ done: true })
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, 15))
        return { json: () => new Promise<never>(() => {}), body: { cancel } }
      } },
    })
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect(await (await request).json()).toEqual({ done: true })
    const { publication } = await late.promise
    const settled = expect(publication).rejects.toBeInstanceOf(PluginStateMiss)
    expect(cancel).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(LATE_READ_TIMEOUT_MS)
    await settled
    expect(cancel).toHaveBeenCalledOnce()
    expect(get).not.toHaveBeenCalled()
  })

  it('discards pointer headers arriving after the background budget', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const json = vi.fn()
    const cancel = vi.fn(async () => undefined)
    const late = Promise.withResolvers<{ publication: Promise<unknown> }>()
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/', async (c) => {
      await expect(readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY, publication => late.resolve({ publication }))).rejects.toBeInstanceOf(PluginStateMiss)
      return c.json({ done: true })
    })
    const request = app.request('/', undefined, {
      PLUGIN_STATE: { get: vi.fn() },
      PLUGIN_STATE_POINTERS: { get: async () => {
        await new Promise(resolve => setTimeout(resolve, R2_POINTER_TIMEOUT_MS + LATE_READ_TIMEOUT_MS + 10))
        return { json, body: { cancel } }
      } },
    })
    await vi.advanceTimersByTimeAsync(R2_POINTER_TIMEOUT_MS + 1)
    expect(await (await request).json()).toEqual({ done: true })
    const { publication } = await late.promise
    const settled = expect(publication).rejects.toBeInstanceOf(PluginStateMiss)
    await vi.advanceTimersByTimeAsync(LATE_READ_TIMEOUT_MS + 10)
    await settled
    expect(json).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('does not read the timing clock for an unsampled request', async () => {
    const key = await pluginStateImmutableKey(KEY, '2')
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => { throw new Error('unsampled timing clock called') })
    try {
      const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
      app.get('/', async c => c.json(await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)))
      const response = await app.request('/', undefined, {
        PLUGIN_STATE: { get: async () => ({ value: 'new' }) },
        PLUGIN_STATE_POINTERS: { get: async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: key }) }) },
      })
      expect(await response.json()).toEqual({ value: { value: 'new' }, revision: '2' })
      expect(clock).not.toHaveBeenCalled()
    }
    finally {
      clock.mockRestore()
    }
  })
})

describe('pointer Cache API layer and hostname canonicalization', () => {
  it('serves a document eviction from the cached R2 pointer with zero R2 GETs on both read and reconcile', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.pointer-cache-hit'
    const appKey = await pluginStateAppKey(appId)
    const kvKey = await pluginStateImmutableKey(appKey, '5')
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '5', kvKey }) }))
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, built_at: 5, exists: false }))
    const app = new Hono()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ builtAt: session?.doc.built_at, metrics })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    // Cold fill: reads R2 once, caches doc + pointer, reconciles once (2 R2 GETs).
    const cold = await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()
    expect(cold).toMatchObject({ builtAt: 5, metrics: { r2_pointer_reads: 1, r2_pointer_cache_hits: 0, kv_value_reads: 1 } })
    expect(getPointer).toHaveBeenCalledTimes(2)
    expect(cache.docPuts()).toHaveLength(1)
    expect(cache.pointerPuts()).toHaveLength(1)
    const [, pointerResp] = cache.pointerPuts()[0] as unknown as [Request, Response]
    expect(pointerResp.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
    expect(pointerResp.headers.get('Cache-Tag')).toBe(pluginStateAppCacheTag(appId))

    // Evict ONLY the document entry (e.g. large manifest/app eviction) and isolate memory.
    for (const url of [...cache.entries.keys()]) {
      if (!isPointerUrl(url))
        cache.entries.delete(url)
    }
    resetPluginStateMemory()
    getPointer.mockClear()

    // Document misses, pointer cache hits: 0 R2 GETs on read AND 0 R2 GETs on reconcile.
    const refilled = await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()
    expect(refilled).toMatchObject({ builtAt: 5, metrics: { r2_pointer_reads: 0, r2_pointer_cache_hits: 1, kv_value_reads: 1 } })
    expect(getPointer).not.toHaveBeenCalled()
    expect(cache.revisions()).toEqual(['5'])
  })

  it.each([false, true])('serves evicted absent/tombstone doc from cached pointer with zero R2 and zero KV GETs (deleted=%s)', async (deleted) => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'true')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = `com.example.pointer-null-${deleted}`
    const getPointer = vi.fn(async () => deleted ? { json: async () => ({ f: 1, generation: '2', kvKey: null }) } : null)
    const getValue = vi.fn()
    const app = new Hono()
    app.get('/', async (c) => {
      const metrics = startPluginStateReadMetrics(c)
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ source: session ? 'kv' : 'db', metrics })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    await app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    expect(getPointer).toHaveBeenCalledTimes(2)

    // Evict only the doc entry; keep the pointer cache entry.
    for (const url of [...cache.entries.keys()]) {
      if (!isPointerUrl(url))
        cache.entries.delete(url)
    }
    getPointer.mockClear()

    const after = await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()
    expect(after).toMatchObject({
      source: deleted ? 'kv' : 'db',
      metrics: { r2_pointer_reads: 0, r2_pointer_cache_hits: 1, kv_value_reads: 0 },
    })
    expect(getPointer).not.toHaveBeenCalled()
    expect(getValue).not.toHaveBeenCalled()
  })

  it('invalidates both cached document and cached pointer when the app tag is purged on publish', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.publish-purge'
    const appKey = await pluginStateAppKey(appId)
    const kvKey1 = await pluginStateImmutableKey(appKey, '1')
    const kvKey2 = await pluginStateImmutableKey(appKey, '2')
    let gen = '1'
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: gen, kvKey: gen === '1' ? kvKey1 : kvKey2 }) }))
    const getValue = vi.fn(async (key: string) => ({ f: 1, app_id: appId, built_at: key === kvKey2 ? 2 : 1, exists: false }))
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ builtAt: session?.doc.built_at })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()).toEqual({ builtAt: 1 })
    expect(cache.entries.size).toBe(2)

    // Publish gen 2 and purge the app's plugin-state tag.
    gen = '2'
    cache.purgeTag(pluginStateAppCacheTag(appId))
    expect(cache.entries.size).toBe(0)

    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()).toEqual({ builtAt: 2 })
    expect(cache.revisions()).toEqual(['2'])
  })

  it('falls back to R2 and deletes a stale doc when a tag purge evicts the cached pointer mid-fill', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.mid-fill-purge'
    const appKey = await pluginStateAppKey(appId)
    const kvKey1 = await pluginStateImmutableKey(appKey, '1')
    const kvKey2 = await pluginStateImmutableKey(appKey, '2')
    let gen = '1'
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: gen, kvKey: gen === '1' ? kvKey1 : kvKey2 }) }))
    let purgeOnKvRead = false
    const getValue = vi.fn(async (key: string) => {
      if (purgeOnKvRead) {
        purgeOnKvRead = false
        // Publication 2 lands and purges the tag after we read the cached gen-1 pointer.
        gen = '2'
        cache.purgeTag(pluginStateAppCacheTag(appId))
      }
      return { f: 1, app_id: appId, built_at: key === kvKey2 ? 2 : 1, exists: false }
    })
    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.json({ builtAt: session?.doc.built_at })
    })
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    // Initial warm of gen 1 (both doc + pointer cached).
    await app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    // Evict doc only so next request uses pointer cache HIT.
    for (const url of [...cache.entries.keys()]) {
      if (!isPointerUrl(url))
        cache.entries.delete(url)
    }
    resetPluginStateMemory()
    getPointer.mockClear()
    purgeOnKvRead = true

    // Request reads cached pointer (gen 1), KV read triggers gen-2 publish + purge,
    // reconcile sees pointer missing from cache, checks R2 (gen 2), and deletes stale gen-1 doc.
    await app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    expect(getPointer).toHaveBeenCalledOnce()
    expect(cache.revisions()).toEqual([])

    // Next request immediately sees gen 2.
    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()).toEqual({ builtAt: 2 })
    expect(cache.revisions()).toEqual(['2'])
  })

  it('deletes the pointer cache entry strictly before the document entry when a cold fill is superseded', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    const deleteOrder: string[] = []
    const rawDelete = cache.delete.getMockImplementation()!
    cache.delete.mockImplementation(async (request: Request) => {
      deleteOrder.push(isPointerUrl(request.url) ? 'pointer' : 'doc')
      return rawDelete(request)
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.delete-order'
    const appKey = await pluginStateAppKey(appId)
    const kvKey1 = await pluginStateImmutableKey(appKey, '1')
    const kvKey2 = await pluginStateImmutableKey(appKey, '2')
    const getPointer = vi.fn()
      .mockResolvedValueOnce({ json: async () => ({ f: 1, generation: '1', kvKey: kvKey1 }) })
      .mockResolvedValue({ json: async () => ({ f: 1, generation: '2', kvKey: kvKey2 }) })
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, built_at: 1, exists: false }))
    const app = new Hono()
    app.get('/', async c => c.json({ ok: Boolean(await startPluginStateRequest(c, appId, 'device')) }))

    await app.request('https://plugin.eu.capgo.app/', undefined, { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } })
    expect(deleteOrder).toEqual(['pointer', 'doc'])
  })

  it('evicts a stale cached pointer when its immutable KV value is missing (e.g. GCd after lost purge)', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.gc-evict'
    const tag = pluginStateAppCacheTag(appId)
    const kvKey1 = await pluginStateImmutableKey(KEY, '1')
    const kvKey2 = await pluginStateImmutableKey(KEY, '2')
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '2', kvKey: kvKey2 }) }))
    const getValue = vi.fn(async (key: string) => key === kvKey2 ? { ok: true } : null)
    const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace } }>()
    app.get('/seed', async (c) => {
      const helper = new CacheHelper(c)
      await helper.putJson(buildPointerCacheRequest(helper, KEY, [tag]), { p: { f: 1, generation: '1', kvKey: kvKey1 } }, 86400, { tags: [tag] })
      return c.json({ seeded: true })
    })
    app.get('/read', async (c) => {
      try {
        return c.json({ result: await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY, undefined, { cacheTags: [tag] }) })
      }
      catch {
        return c.json({ miss: true })
      }
    })
    const env = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }
    await app.request('https://plugin.eu.capgo.app/seed', undefined, env)
    expect(cache.entries.size).toBe(1)

    // First read hits stale cached pointer -> KV returns null -> deletes stale pointer from cache.
    expect(await (await app.request('https://plugin.eu.capgo.app/read', undefined, env)).json()).toEqual({ miss: true })
    expect(getPointer).not.toHaveBeenCalled()
    expect(cache.entries.size).toBe(0)

    // Next read misses pointer cache -> reads fresh gen-2 pointer from R2 -> succeeds.
    expect(await (await app.request('https://plugin.eu.capgo.app/read', undefined, env)).json()).toEqual({ result: { value: { ok: true }, revision: '2' } })
    expect(getPointer).toHaveBeenCalledOnce()
  })

  it('scopes manifest pointer cache keys by app tag so different apps cannot collide', async () => {
    const app = new Hono()
    app.get('/', (c) => {
      const helper = new CacheHelper(c)
      const manifestKey = pluginStateManifestKey(42)
      return c.json({
        a: buildPointerCacheRequest(helper, manifestKey, [pluginStateAppCacheTag('com.example.a')]).url,
        b: buildPointerCacheRequest(helper, manifestKey, [pluginStateAppCacheTag('com.example.b')]).url,
      })
    })
    const { a, b } = await (await app.request('https://plugin.eu.capgo.app/')).json() as { a: string, b: string }
    expect(a).not.toBe(b)
  })

  it('deduplicates concurrent cold putDocument + reconcileDocument calls for the same revision in one isolate', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    const putGate = Promise.withResolvers<void>()
    const rawPut = cache.put.getMockImplementation()!
    let gatedDocPut = false
    let gatedPointerPut = false
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (!isPointerUrl(request.url) && !gatedDocPut) {
        gatedDocPut = true
        await putGate.promise
      }
      else if (isPointerUrl(request.url) && !gatedPointerPut) {
        gatedPointerPut = true
        await putGate.promise
      }
      return rawPut(request, response)
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.concurrent-dedup'
    const appKey = await pluginStateAppKey(appId)
    const kvKey = await pluginStateImmutableKey(appKey, '1')
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '1', kvKey }) }))
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, built_at: 1, exists: false }))
    const app = new Hono()
    app.get('/', async c => c.json({ ok: Boolean(await startPluginStateRequest(c, appId, 'device')) }))
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    // Two concurrent cold requests arrive before the first doc/pointer puts land.
    const req1 = app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    await vi.waitFor(() => expect(gatedDocPut && gatedPointerPut).toBe(true))
    const req2 = app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    expect(await (await req2).json()).toEqual({ ok: true })
    putGate.resolve()
    expect(await (await req1).json()).toEqual({ ok: true })

    // Only one doc put + one pointer put + one reconcile R2 read (2 initial reads + 1 reconcile = 3, not 4).
    expect(cache.docPuts()).toHaveLength(1)
    expect(cache.pointerPuts()).toHaveLength(1)
    expect(getPointer).toHaveBeenCalledTimes(3)
  })

  it('serves a concurrent reader from the tiny pointer cache while a large document write is still in flight', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    const docPutGate = Promise.withResolvers<void>()
    const rawPut = cache.put.getMockImplementation()!
    let gatedDocPut = false
    cache.put.mockImplementation(async (request: Request, response: Response) => {
      if (!isPointerUrl(request.url) && !gatedDocPut) {
        gatedDocPut = true
        await docPutGate.promise
      }
      return rawPut(request, response)
    })
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.fast-pointer-put'
    const appKey = await pluginStateAppKey(appId)
    const kvKey = await pluginStateImmutableKey(appKey, '1')
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '1', kvKey }) }))
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, built_at: 1, exists: false }))
    const app = new Hono()
    app.get('/', async c => c.json({ ok: Boolean(await startPluginStateRequest(c, appId, 'device')) }))
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    const req1 = app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    await vi.waitFor(() => expect(gatedDocPut && cache.entries.size === 1).toBe(true))
    const req2 = app.request('https://plugin.eu.capgo.app/', undefined, bindings)
    expect(await (await req2).json()).toEqual({ ok: true })
    docPutGate.resolve()
    expect(await (await req1).json()).toEqual({ ok: true })

    // req1 read R2 once and reconciled once; req2 hit the pointer cache (0 R2 GETs) and skipped duplicate put.
    expect(getPointer).toHaveBeenCalledTimes(2)
    expect(cache.docPuts()).toHaveLength(1)
    expect(cache.pointerPuts()).toHaveLength(1)
  })

  it('normalizes EU alias hosts onto plugin.eu.capgo.app so api.capgo.app, plugin.capgo.app and China hosts share persisted prewarmed entries', async () => {
    expect(canonicalCacheHostname('api.capgo.app')).toBe('plugin.eu.capgo.app')
    expect(canonicalCacheHostname('plugin.capgo.app')).toBe('plugin.eu.capgo.app')
    expect(canonicalCacheHostname('api.capgo.com.cn')).toBe('plugin.eu.capgo.app')
    expect(canonicalCacheHostname('updater.capgo.com.cn')).toBe('plugin.eu.capgo.app')
    // Regional, preprod/dev, local and self-hosted domains stay untouched.
    expect(canonicalCacheHostname('plugin.eu.capgo.app')).toBe('plugin.eu.capgo.app')
    expect(canonicalCacheHostname('plugin.na.capgo.app')).toBe('plugin.na.capgo.app')
    expect(canonicalCacheHostname('plugin.preprod.capgo.app')).toBe('plugin.preprod.capgo.app')
    expect(canonicalCacheHostname('localhost')).toBe('localhost')
    expect(canonicalCacheHostname('updates.selfhosted.example')).toBe('updates.selfhosted.example')

    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })
    const appId = 'com.example.shared-host'
    const appKey = await pluginStateAppKey(appId)
    const kvKey = await pluginStateImmutableKey(appKey, '9')
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '9', kvKey }) }))
    const getValue = vi.fn(async () => ({ f: 1, app_id: appId, built_at: 9, exists: false }))
    const app = new Hono()
    app.get('/', async c => c.json({ builtAt: (await startPluginStateRequest(c, appId, 'device'))?.doc.built_at }))
    const bindings = { PLUGIN_STATE: { get: getValue }, PLUGIN_STATE_POINTERS: { get: getPointer } }

    // Warm via plugin.eu.capgo.app (as snippet forward / prewarm does).
    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).json()).toEqual({ builtAt: 9 })
    getPointer.mockClear()
    getValue.mockClear()

    // Requests arriving on api.capgo.app, plugin.capgo.app (snippetEdgeReplay), api.capgo.com.cn,
    // and updater.capgo.com.cn all hit the exact same cached entry with 0 R2 and 0 KV reads.
    for (const host of ['api.capgo.app', 'plugin.capgo.app', 'api.capgo.com.cn', 'updater.capgo.com.cn'])
      expect(await (await app.request(`https://${host}/`, undefined, bindings)).json()).toEqual({ builtAt: 9 })
    expect(getPointer).not.toHaveBeenCalled()
    expect(getValue).not.toHaveBeenCalled()
  })
})

describe('isolate memory cache sizing and serialization', () => {
  const APP_ID = 'com.example.manifest-memory'
  const ORG_ID = '00000000-0000-4000-8000-000000000001'

  function appDocFixture(appId = APP_ID) {
    return {
      f: 1,
      app_id: appId,
      built_at: 1,
      exists: true,
      owner: { owner_org: ORG_ID, block_provider_infra_requests: false },
      plan: { has_credits: false, customer_id: null, stripe: null },
      channels: [],
      overrides: {},
    }
  }

  function buildManifestDoc(versionId: number, fileCount: number, pathPadding = 48, appId = APP_ID) {
    const pad = 'p'.repeat(pathPadding)
    const hashTail = 'a'.repeat(56)
    const entries = Array.from({ length: fileCount }, (_, index) => {
      const hash = `${String(index).padStart(8, '0')}${hashTail}`
      return {
        file_name: `assets/chunk-${String(index).padStart(5, '0')}.js`,
        file_hash: hash,
        s3_path: `${ORG_ID}/${appId}/${versionId}/${pad}/${index}.js`,
      }
    })
    return {
      f: 1,
      built_at: versionId,
      version_id: versionId,
      app_id: appId,
      deleted: false,
      entries,
      sizes: entries.map((entry, index) => [entry.file_hash, String(1000 + index)] as [string, string]),
    }
  }

  function trackedResponseCache() {
    const entries = new Map<string, { body: Uint8Array, headers: Headers }>()
    const bodyReads = new Map<string, number>()
    const bodyCancels = new Map<string, number>()
    const encoder = new TextEncoder()
    return {
      entries,
      bodyReads,
      bodyCancels,
      seed(url: string, bodyJson: string, revision: string) {
        entries.set(url, {
          body: encoder.encode(bodyJson),
          headers: new Headers({ [PLUGIN_STATE_CACHE.revisionHeader]: revision }),
        })
      },
      cache: {
        match: async (request: Request) => {
          const entry = entries.get(request.url)
          if (!entry)
            return undefined
          const bytes = entry.body
          let emitted = false
          return new Response(new ReadableStream({
            pull(controller) {
              if (!emitted) {
                emitted = true
                bodyReads.set(request.url, (bodyReads.get(request.url) ?? 0) + 1)
                controller.enqueue(bytes)
              }
              controller.close()
            },
            cancel() {
              bodyCancels.set(request.url, (bodyCancels.get(request.url) ?? 0) + 1)
            },
          }, { highWaterMark: 0 }), { headers: entry.headers })
        },
        put: vi.fn(async (request: Request, response: Response) => {
          entries.set(request.url, {
            body: encoder.encode(await response.text()),
            headers: new Headers(response.headers),
          })
        }),
        delete: vi.fn(async (request: Request) => entries.delete(request.url)),
      },
    }
  }

  it('caches a realistic 5,000-file (~1.5 MB) manifest in isolate memory without calling JSON.stringify on cached envelope reads', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const store = trackedResponseCache()
    vi.stubGlobal('caches', { open: async () => store.cache })

    const appUrl = `https://plugin.eu.capgo.app${PLUGIN_STATE_CACHE.app.path}?app_id=${encodeURIComponent(APP_ID)}`
    const manifestUrl = `https://plugin.eu.capgo.app${PLUGIN_STATE_CACHE.manifest.path}?app_id=${encodeURIComponent(APP_ID)}&version_id=101`
    const manifestDoc = buildManifestDoc(101, 5000)
    const manifestEnvelope = JSON.stringify({ v: manifestDoc })
    // Verify fixture is realistically ~1.5 MB JSON (> 1 MiB, which the old 4x / 4 MiB cap rejected).
    expect(manifestEnvelope.length).toBeGreaterThan(1_400_000)
    expect(manifestEnvelope.length).toBeLessThan(2_000_000)

    store.seed(appUrl, JSON.stringify({ v: appDocFixture() }), '1')
    store.seed(manifestUrl, manifestEnvelope, '10')

    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      const loaded = await session?.manifest(101)
      return c.text(String(loaded?.entries.length ?? 0))
    })
    const bindings = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn() } }

    const stringifySpy = vi.spyOn(JSON, 'stringify')
    const parseSpy = vi.spyOn(JSON, 'parse')

    // First request: reads Cache API envelope once, parses once, populates isolate memory with ZERO JSON.stringify calls.
    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).text()).toBe('5000')
    expect(store.bodyReads.get(manifestUrl)).toBe(1)
    expect(stringifySpy).not.toHaveBeenCalled()
    expect(parseSpy).toHaveBeenCalledTimes(2) // app doc + manifest doc

    parseSpy.mockClear()

    // Second request with same revision: reuses isolate memory without reading or parsing the Cache API body.
    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).text()).toBe('5000')
    expect(store.bodyReads.get(manifestUrl)).toBe(1)
    expect(store.bodyCancels.get(manifestUrl)).toBe(1)
    expect(parseSpy).not.toHaveBeenCalled()
    expect(stringifySpy).not.toHaveBeenCalled()

    // Bumping revision invalidates isolate memory and re-reads the new cached body once (still zero JSON.stringify).
    const updatedManifest = buildManifestDoc(101, 5001)
    const updatedEnvelope = JSON.stringify({ v: updatedManifest })
    stringifySpy.mockClear()
    store.seed(manifestUrl, updatedEnvelope, '11')

    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).text()).toBe('5001')
    expect(store.bodyReads.get(manifestUrl)).toBe(2)
    expect(stringifySpy).not.toHaveBeenCalled()
    expect(parseSpy).toHaveBeenCalledTimes(1)
  })

  it('serializes a cold KV document at most once across rememberDoc and Cache API put', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const cache = memoryCache()
    vi.stubGlobal('caches', { open: async () => cache })

    const appId = 'com.example.cold-single-stringify'
    const appKey = await pluginStateAppKey(appId)
    const kvKey = await pluginStateImmutableKey(appKey, '1')
    const doc = appDocFixture(appId)
    const getPointer = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '1', kvKey }) }))
    const getValue = vi.fn(async () => doc)

    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, appId, 'device')
      return c.text(session ? 'kv' : 'db')
    })
    const stringifySpy = vi.spyOn(JSON, 'stringify')
    const response = await app.request('https://plugin.eu.capgo.app/', undefined, {
      PLUGIN_STATE: { get: getValue },
      PLUGIN_STATE_POINTERS: { get: getPointer },
    })
    expect(await response.text()).toBe('kv')
    // 1 stringify for the app doc envelope + 1 stringify for the pointer cache entry (never 2 for the doc).
    const docStringifyCalls = stringifySpy.mock.calls.filter(([arg]) => typeof arg === 'object' && arg !== null && ('v' in arg || 'app_id' in arg))
    expect(docStringifyCalls).toHaveLength(1)
  })

  it('rejects oversized documents past MEMORY_MAX_DOCUMENT_BYTES without calling JSON.stringify', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const store = trackedResponseCache()
    vi.stubGlobal('caches', { open: async () => store.cache })

    const appUrl = `https://plugin.eu.capgo.app${PLUGIN_STATE_CACHE.app.path}?app_id=${encodeURIComponent(APP_ID)}`
    const manifestUrl = `https://plugin.eu.capgo.app${PLUGIN_STATE_CACHE.manifest.path}?app_id=${encodeURIComponent(APP_ID)}&version_id=202`
    const maxRawBytes = Math.floor(MEMORY_MAX_DOCUMENT_BYTES / MEMORY_ESTIMATED_HEAP_MULTIPLIER)
    // Build a valid manifest slightly larger than maxRawBytes (> 4 MiB JSON).
    const oversizedDoc = buildManifestDoc(202, 2000, Math.ceil(maxRawBytes / 2000))
    const oversizedEnvelope = JSON.stringify({ v: oversizedDoc })
    expect(oversizedEnvelope.length - 6).toBeGreaterThan(maxRawBytes)

    store.seed(appUrl, JSON.stringify({ v: appDocFixture() }), '1')
    store.seed(manifestUrl, oversizedEnvelope, '20')

    const app = new Hono()
    app.get('/', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      const loaded = await session?.manifest(202)
      return c.text(String(loaded?.entries.length ?? 0))
    })
    const bindings = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn() } }
    const stringifySpy = vi.spyOn(JSON, 'stringify')

    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).text()).toBe('2000')
    expect(await (await app.request('https://plugin.eu.capgo.app/', undefined, bindings)).text()).toBe('2000')
    // Not stored in isolate memory, so both requests read the Cache API body and neither calls JSON.stringify.
    expect(store.bodyReads.get(manifestUrl)).toBe(2)
    expect(store.bodyCancels.get(manifestUrl) ?? 0).toBe(0)
    expect(stringifySpy).not.toHaveBeenCalled()
  })

  it('enforces LRU eviction under MEMORY_MAX_BYTES while keeping recently accessed manifests resident', async () => {
    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const store = trackedResponseCache()
    vi.stubGlobal('caches', { open: async () => store.cache })

    const appUrl = `https://plugin.eu.capgo.app${PLUGIN_STATE_CACHE.app.path}?app_id=${encodeURIComponent(APP_ID)}`
    store.seed(appUrl, JSON.stringify({ v: appDocFixture() }), '1')

    // Build manifests near the upper per-doc size (~3.2 MiB JSON -> ~6.4 MiB estimated each).
    // With MEMORY_MAX_BYTES = 24 MiB, 3 of them fit (~19.2 MiB) and a 4th (~25.6 MiB) evicts the LRU entry.
    const perDocRawTarget = Math.floor((MEMORY_MAX_BYTES / MEMORY_ESTIMATED_HEAP_MULTIPLIER) * 0.27)
    expect(perDocRawTarget * MEMORY_ESTIMATED_HEAP_MULTIPLIER).toBeLessThan(MEMORY_MAX_DOCUMENT_BYTES)
    const versionIds = [301, 302, 303, 304]
    const urls = new Map<number, string>()
    for (const versionId of versionIds) {
      const url = `https://plugin.eu.capgo.app${PLUGIN_STATE_CACHE.manifest.path}?app_id=${encodeURIComponent(APP_ID)}&version_id=${versionId}`
      const doc = buildManifestDoc(versionId, 1000, Math.ceil(perDocRawTarget / 1000))
      const envelope = JSON.stringify({ v: doc })
      expect((envelope.length - 6) * MEMORY_ESTIMATED_HEAP_MULTIPLIER).toBeLessThan(MEMORY_MAX_DOCUMENT_BYTES)
      store.seed(url, envelope, String(versionId))
      urls.set(versionId, url)
    }

    const app = new Hono()
    app.get('/:versionId', async (c) => {
      const session = await startPluginStateRequest(c, APP_ID, 'device')
      const loaded = await session?.manifest(Number(c.req.param('versionId')))
      return c.text(String(loaded?.version_id ?? 0))
    })
    const bindings = { PLUGIN_STATE: { get: vi.fn() }, PLUGIN_STATE_POINTERS: { get: vi.fn() } }

    // Fill cache with 301, 302, 303 (all three fit within MEMORY_MAX_BYTES).
    for (const id of [301, 302, 303])
      expect(await (await app.request(`https://plugin.eu.capgo.app/${id}`, undefined, bindings)).text()).toBe(String(id))
    // Touch 301 so it becomes MRU; 302 is now the LRU manifest.
    expect(await (await app.request('https://plugin.eu.capgo.app/301', undefined, bindings)).text()).toBe('301')
    expect(store.bodyReads.get(urls.get(301)!)).toBe(1)

    // Loading 304 exceeds MEMORY_MAX_BYTES and evicts LRU (appDoc or 302 — in particular 302, not 301).
    expect(await (await app.request('https://plugin.eu.capgo.app/304', undefined, bindings)).text()).toBe('304')

    // 301 was recently used so it must still be served from isolate memory (still 1 body read).
    expect(await (await app.request('https://plugin.eu.capgo.app/301', undefined, bindings)).text()).toBe('301')
    expect(store.bodyReads.get(urls.get(301)!)).toBe(1)

    // 302 was evicted under MEMORY_MAX_BYTES, so reading it again re-reads its Cache API body.
    expect(await (await app.request('https://plugin.eu.capgo.app/302', undefined, bindings)).text()).toBe('302')
    expect(store.bodyReads.get(urls.get(302)!)).toBe(2)
  })
})

describe('region-aware R2 pointer timeout', () => {
  it('uses 50 ms in EU/API/local/preprod and 300 ms in non-EU regional plugin workers', () => {
    expect(R2_POINTER_TIMEOUT_MS).toBe(50)
    expect(NON_EU_R2_POINTER_TIMEOUT_MS).toBe(300)
    expect(r2PointerTimeoutMs()).toBe(50)

    const envCtx = (envName?: string) => ({ env: envName === undefined ? {} : { ENV_NAME: envName } }) as any
    for (const envName of [undefined, '', 'capgo_plugin-eu-prod', 'capgo_api-prod', 'capgo_plugin-local', 'capgo_plugin-preprod'])
      expect(r2PointerTimeoutMs(envCtx(envName))).toBe(50)

    for (const envName of [
      'capgo_plugin-na-prod',
      'capgo_plugin-sa-prod',
      'capgo_plugin-oc-prod',
      'capgo_plugin-as-prod',
      'capgo_plugin-hk-prod',
      'capgo_plugin-jp-prod',
      'capgo_plugin-af-prod',
      'capgo_plugin-me-prod',
    ])
      expect(r2PointerTimeoutMs(envCtx(envName))).toBe(300)
  })

  it('gives non-EU workers 300 ms for cross-ocean R2 pointer reads while keeping 50 ms in EU', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const key = await pluginStateImmutableKey(KEY, '2')
    const delayedPointer = (delayMs: number) => ({
      json: async () => ({ f: 1, generation: '2', kvKey: key }),
      delayMs,
    })

    const runWithDelay = async (envName: string, delayMs: number) => {
      const app = new Hono<{ Bindings: { PLUGIN_STATE: KVNamespace, ENV_NAME: string } }>()
      app.get('/', async (c) => {
        const metrics = startPluginStateReadMetrics(c)
        try {
          const pub = await readPublishedPluginState(c, c.env.PLUGIN_STATE, KEY)
          return c.json({ ok: true, pub, timeouts: metrics.r2_pointer_timeouts })
        }
        catch {
          return c.json({ ok: false, timeouts: metrics.r2_pointer_timeouts })
        }
      })
      const pending = app.request('/', undefined, {
        ENV_NAME: envName,
        PLUGIN_STATE: { get: async () => ({ value: 'ok' }) },
        PLUGIN_STATE_POINTERS: {
          get: async () => {
            const p = delayedPointer(delayMs)
            await new Promise(resolve => setTimeout(resolve, p.delayMs))
            return { json: p.json, body: { cancel: vi.fn(async () => undefined) } }
          },
        },
      })
      await vi.advanceTimersByTimeAsync(Math.max(delayMs, NON_EU_R2_POINTER_TIMEOUT_MS) + 10)
      return await (await pending).json() as { ok: boolean, timeouts: number, pub?: { revision: string } }
    }

    expect(await runWithDelay('capgo_plugin-eu-prod', 150)).toEqual({ ok: false, timeouts: 1 })
    expect(await runWithDelay('capgo_plugin-na-prod', 150)).toMatchObject({ ok: true, timeouts: 0, pub: { revision: '2' } })
    expect(await runWithDelay('capgo_plugin-na-prod', 350)).toEqual({ ok: false, timeouts: 1 })
  })
})
