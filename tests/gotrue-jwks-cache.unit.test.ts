import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'

const JWKS_URL = 'https://gotrue/.well-known/jwks.json'
const JWKS_BODY = JSON.stringify({ keys: [{ kid: 'k1', kty: 'EC' }] })
const JWKS_BODY_V2 = JSON.stringify({ keys: [{ kid: 'k2', kty: 'EC' }] })

type JwksCacheModule = typeof import('../cloudflare_workers/gotrue/jwks_cache.ts')
let cachedJwks: JwksCacheModule['cachedJwks']
let jwksCacheKey: JwksCacheModule['jwksCacheKey']

function memoryCache() {
  const entries = new Map<string, Response>()
  return {
    entries,
    match: vi.fn(async (key: Request) => entries.get(key.url)?.clone()),
    put: vi.fn(async (key: Request, response: Response) => {
      entries.set(key.url, response)
    }),
  }
}

function noopCache() {
  return {
    match: vi.fn(async () => undefined),
    put: vi.fn(async () => {}),
  }
}

function executionContext() {
  const pending: Promise<unknown>[] = []
  return {
    pending,
    ctx: { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext,
  }
}

let cache: ReturnType<typeof memoryCache>

beforeEach(async () => {
  vi.resetModules()
  ;({ cachedJwks, jwksCacheKey } = await import('../cloudflare_workers/gotrue/jwks_cache.ts'))
  cache = memoryCache()
  vi.stubGlobal('caches', { default: cache })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('jwksCacheKey', () => {
  it('keys a GET of the JWKS by the Worker version', () => {
    expect(jwksCacheKey(new Request(JWKS_URL), 'v1')?.url).toBe('https://gotrue.internal/.well-known/jwks.json?version=v1')
    expect(jwksCacheKey(new Request(JWKS_URL), 'v2')?.url).not.toBe(jwksCacheKey(new Request(JWKS_URL), 'v1')?.url)
  })

  it('skips other paths, other methods and a missing version', () => {
    expect(jwksCacheKey(new Request('https://gotrue/user'), 'v1')).toBeNull()
    expect(jwksCacheKey(new Request(JWKS_URL, { method: 'POST' }), 'v1')).toBeNull()
    expect(jwksCacheKey(new Request(JWKS_URL, { method: 'HEAD' }), 'v1')).toBeNull()
    expect(jwksCacheKey(new Request(JWKS_URL), undefined)).toBeNull()
  })
})

describe('cachedJwks', () => {
  it('serves in-isolate cache hits with 0 extra origin or caches.default calls and fresh Response per caller', async () => {
    const noop = noopCache()
    vi.stubGlobal('caches', { default: noop })

    const key = jwksCacheKey(new Request(JWKS_URL), 'v1')!
    const origin = vi.fn(async () => new Response(JWKS_BODY, { headers: { 'content-type': 'application/json; charset=utf-8' } }))
    const first = executionContext()

    const miss = await cachedJwks(key, first.ctx, origin)
    await Promise.all(first.pending)
    expect(miss.status).toBe(200)
    expect(miss.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(miss.headers.get('cache-control')).toBe('public, max-age=600')
    expect(await miss.text()).toBe(JWKS_BODY)

    // Subsequent hits are served straight from the in-isolate L1 cache even when caches.default no-ops.
    const hit1 = await cachedJwks(jwksCacheKey(new Request(JWKS_URL), 'v1')!, executionContext().ctx, origin)
    const hit2 = await cachedJwks(jwksCacheKey(new Request(JWKS_URL), 'v1')!, executionContext().ctx, origin)
    expect(hit1).not.toBe(hit2)
    expect(await hit1.text()).toBe(JWKS_BODY)
    expect(await hit2.text()).toBe(JWKS_BODY)
    expect(hit1.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(hit1.headers.get('cache-control')).toBe('public, max-age=600')
    expect(origin).toHaveBeenCalledTimes(1)
    expect(noop.match).toHaveBeenCalledTimes(1)
  })

  it('refreshes cleanly after the 600s TTL expires', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'))
    vi.stubGlobal('caches', { default: noopCache() })

    let call = 0
    const origin = vi.fn(async () => new Response(++call === 1 ? JWKS_BODY : JWKS_BODY_V2, {
      headers: { 'content-type': 'application/json' },
    }))
    const key = jwksCacheKey(new Request(JWKS_URL), 'v1')!

    const first = executionContext()
    expect(await (await cachedJwks(key, first.ctx, origin)).text()).toBe(JWKS_BODY)
    await Promise.all(first.pending)

    vi.advanceTimersByTime(599_999)
    expect(await (await cachedJwks(key, executionContext().ctx, origin)).text()).toBe(JWKS_BODY)
    expect(origin).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1)
    const refreshed = executionContext()
    expect(await (await cachedJwks(key, refreshed.ctx, origin)).text()).toBe(JWKS_BODY_V2)
    await Promise.all(refreshed.pending)
    expect(origin).toHaveBeenCalledTimes(2)
  })

  it('invalidates immediately on versionId rotation and bounds in-isolate memory to 4 versions (LRU)', async () => {
    vi.stubGlobal('caches', { default: noopCache() })

    const origin = vi.fn(async (version: string) => new Response(JSON.stringify({ keys: [{ kid: version, kty: 'EC' }] }), {
      headers: { 'content-type': 'application/json' },
    }))
    const fetchVersion = async (version: string) => {
      const ctx = executionContext()
      const res = await cachedJwks(jwksCacheKey(new Request(JWKS_URL), version)!, ctx.ctx, () => origin(version))
      await Promise.all(ctx.pending)
      return res.json() as Promise<{ keys: Array<{ kid: string }> }>
    }

    expect((await fetchVersion('v1')).keys[0].kid).toBe('v1')
    expect((await fetchVersion('v2')).keys[0].kid).toBe('v2')
    expect((await fetchVersion('v3')).keys[0].kid).toBe('v3')
    expect((await fetchVersion('v4')).keys[0].kid).toBe('v4')
    expect(origin).toHaveBeenCalledTimes(4)

    // Touch v1 so v2 becomes least-recently-used.
    expect((await fetchVersion('v1')).keys[0].kid).toBe('v1')
    expect(origin).toHaveBeenCalledTimes(4)

    // Inserting v5 evicts v2 while keeping v1, v3, v4, v5 cached.
    expect((await fetchVersion('v5')).keys[0].kid).toBe('v5')
    expect(origin).toHaveBeenCalledTimes(5)

    for (const warm of ['v1', 'v3', 'v4', 'v5'])
      expect((await fetchVersion(warm)).keys[0].kid).toBe(warm)
    expect(origin).toHaveBeenCalledTimes(5)

    // v2 was evicted and must refetch.
    expect((await fetchVersion('v2')).keys[0].kid).toBe('v2')
    expect(origin).toHaveBeenCalledTimes(6)
  })

  it('deduplicates concurrent cold requests via singleflight and cleans up on error', async () => {
    vi.stubGlobal('caches', { default: noopCache() })
    const key = jwksCacheKey(new Request(JWKS_URL), 'v-singleflight')!

    let resolveOrigin!: (res: Response) => void
    const origin = vi.fn(() => new Promise<Response>((resolveFn) => {
      resolveOrigin = resolveFn
    }))

    const contexts = Array.from({ length: 8 }, () => executionContext())
    const requests = contexts.map(({ ctx }) => cachedJwks(key, ctx, origin))
    await vi.waitFor(() => expect(origin).toHaveBeenCalledTimes(1))

    resolveOrigin(new Response(JWKS_BODY, { headers: { 'content-type': 'application/json' } }))
    const responses = await Promise.all(requests)
    await Promise.all(contexts.flatMap(({ pending }) => pending))

    expect(origin).toHaveBeenCalledTimes(1)
    for (const response of responses) {
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(JWKS_BODY)
    }

    // Rejected origin clears in-flight state so the next request recovers cleanly.
    const errKey = jwksCacheKey(new Request(JWKS_URL), 'v-reject')!
    let rejectOrigin!: (err: Error) => void
    const failingOrigin = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => {
        rejectOrigin = reject
      }))
      .mockImplementationOnce(async () => new Response(JWKS_BODY, { headers: { 'content-type': 'application/json' } }))

    const errCtx1 = executionContext()
    const errCtx2 = executionContext()
    const p1 = cachedJwks(errKey, errCtx1.ctx, failingOrigin)
    const p2 = cachedJwks(errKey, errCtx2.ctx, failingOrigin)
    await vi.waitFor(() => expect(failingOrigin).toHaveBeenCalledTimes(1))
    rejectOrigin(new Error('DO unavailable'))

    await expect(p1).rejects.toThrow('DO unavailable')
    await expect(p2).rejects.toThrow('DO unavailable')
    await Promise.all([...errCtx1.pending, ...errCtx2.pending])

    const recovered = executionContext()
    expect(await (await cachedJwks(errKey, recovered.ctx, failingOrigin)).text()).toBe(JWKS_BODY)
    await Promise.all(recovered.pending)
    expect(failingOrigin).toHaveBeenCalledTimes(2)
  })

  it('evicts an in-flight entry once it exceeds IN_FLIGHT_MAX_AGE_MS (15s) and lets newer callers recover', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'))
    vi.stubGlobal('caches', { default: noopCache() })

    const key = jwksCacheKey(new Request(JWKS_URL), 'v-stale-inflight')!
    let resolveStaleLeader!: (res: Response) => void
    const origin = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolveFn) => {
        resolveStaleLeader = resolveFn
      }))
      .mockImplementationOnce(async () => new Response(JWKS_BODY_V2, { headers: { 'content-type': 'application/json' } }))

    const leaderCtx = executionContext()
    const staleLeader = cachedJwks(key, leaderCtx.ctx, origin)
    // Flush microtasks (cache.match -> origin) without advancing fake timers.
    for (let i = 0; i < 4; i++)
      await Promise.resolve()
    expect(origin).toHaveBeenCalledTimes(1)

    // Before 15s, a follower still coalesces onto the existing in-flight load.
    vi.advanceTimersByTime(14_999)
    const earlyFollowerCtx = executionContext()
    const earlyFollower = cachedJwks(key, earlyFollowerCtx.ctx, origin)
    for (let i = 0; i < 4; i++)
      await Promise.resolve()
    expect(origin).toHaveBeenCalledTimes(1)

    // At 15s, the stale in-flight entry is evicted immediately before joining.
    vi.advanceTimersByTime(1)
    const freshCtx = executionContext()
    const fresh = await cachedJwks(key, freshCtx.ctx, origin)
    await Promise.all(freshCtx.pending)
    expect(origin).toHaveBeenCalledTimes(2)
    expect(fresh.status).toBe(200)
    expect(await fresh.text()).toBe(JWKS_BODY_V2)

    // Settle the old abandoned leader and ensure no unhandled rejection occurs.
    resolveStaleLeader(new Response('stale', { status: 503 }))
    const [staleRes, earlyRes] = await Promise.all([staleLeader, earlyFollower])
    await Promise.all([...leaderCtx.pending, ...earlyFollowerCtx.pending])
    expect(staleRes.status).toBe(503)
    expect(earlyRes.status).toBe(503)

    // Subsequent hits are served from the fresh L1 cache with 0 extra origin calls.
    const cachedHit = await cachedJwks(key, executionContext().ctx, origin)
    expect(await cachedHit.text()).toBe(JWKS_BODY_V2)
    expect(origin).toHaveBeenCalledTimes(2)
  })

  it('never caches non-200, invalid JSON, or empty-keyset JWKS responses and recovers on the next call', async () => {
    const badResponses = [
      () => new Response('down', { status: 503, headers: { 'content-type': 'text/plain' } }),
      () => new Response(null, { status: 204 }),
      () => new Response('not-json', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
      () => new Response('{"keys":"bad"}', { status: 200, headers: { 'content-type': 'application/json' } }),
      () => new Response('{"keys":[]}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ]

    for (const [index, makeBad] of badResponses.entries()) {
      const key = jwksCacheKey(new Request(JWKS_URL), `bad-${index}`)!
      const origin = vi.fn()
        .mockImplementationOnce(async () => makeBad())
        .mockImplementationOnce(async () => new Response(JWKS_BODY, { headers: { 'content-type': 'application/json' } }))

      const first = executionContext()
      const bad = await cachedJwks(key, first.ctx, origin)
      await Promise.all(first.pending)
      expect(cache.put).not.toHaveBeenCalled()
      if (bad.status !== 204)
        expect(await bad.text()).toBeDefined()

      const second = executionContext()
      const good = await cachedJwks(key, second.ctx, origin)
      await Promise.all(second.pending)
      expect(good.status).toBe(200)
      expect(await good.text()).toBe(JWKS_BODY)
      expect(origin).toHaveBeenCalledTimes(2)
      cache.put.mockClear()
    }

    // An empty keyset already sitting in L2 caches.default is ignored and refetched from origin.
    const l2Key = jwksCacheKey(new Request(JWKS_URL), 'bad-l2-empty-keys')!
    cache.entries.set(l2Key.url, new Response('{"keys":[]}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600' },
    }))
    const l2Origin = vi.fn(async () => new Response(JWKS_BODY, { headers: { 'content-type': 'application/json' } }))
    const l2Ctx = executionContext()
    const l2Res = await cachedJwks(l2Key, l2Ctx.ctx, l2Origin)
    await Promise.all(l2Ctx.pending)
    expect(l2Origin).toHaveBeenCalledTimes(1)
    expect(await l2Res.text()).toBe(JWKS_BODY)
  })

  it('sanitizes headers before caching in L1 and L2 caches.default', async () => {
    const key = jwksCacheKey(new Request(JWKS_URL), 'v-headers')!
    const origin = vi.fn(async () => new Response(JWKS_BODY, {
      status: 200,
      headers: {
        'content-type': 'application/jwk-set+json',
        'cache-control': 'private, no-store',
        'set-cookie': 'sb-session=secret; HttpOnly',
        'vary': '*',
        'x-internal-debug': 'drop-me',
      },
    }))
    const first = executionContext()

    const response = await cachedJwks(key, first.ctx, origin)
    await Promise.all(first.pending)

    const stored = cache.entries.get(key.url)
    expect(stored).toBeDefined()
    for (const target of [response, stored!]) {
      expect(target.headers.get('content-type')).toBe('application/jwk-set+json')
      expect(target.headers.get('cache-control')).toBe('public, max-age=600')
      expect(target.headers.get('set-cookie')).toBeNull()
      expect(target.headers.get('vary')).toBeNull()
      expect(target.headers.get('x-internal-debug')).toBeNull()
    }
  })

  it('promotes valid L2 caches.default hits into L1 (respecting Age) without calling origin', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'))

    const key = jwksCacheKey(new Request(JWKS_URL), 'v-l2')!
    cache.entries.set(key.url, new Response(JWKS_BODY, {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600', 'age': '200' },
    }))
    const origin = vi.fn(async () => new Response(JWKS_BODY_V2, { headers: { 'content-type': 'application/json' } }))

    const first = executionContext()
    expect(await (await cachedJwks(key, first.ctx, origin)).text()).toBe(JWKS_BODY)
    await Promise.all(first.pending)
    expect(origin).toHaveBeenCalledTimes(0)
    expect(cache.match).toHaveBeenCalledTimes(1)

    // Now served from L1 without touching L2.
    expect(await (await cachedJwks(key, executionContext().ctx, origin)).text()).toBe(JWKS_BODY)
    expect(cache.match).toHaveBeenCalledTimes(1)

    // Remaining TTL was 400s (600 - 200). Clear L2 and advance 400s -> refreshes from origin.
    cache.entries.clear()
    vi.advanceTimersByTime(400_000)
    const afterExpiry = executionContext()
    expect(await (await cachedJwks(key, afterExpiry.ctx, origin)).text()).toBe(JWKS_BODY_V2)
    await Promise.all(afterExpiry.pending)
    expect(origin).toHaveBeenCalledTimes(1)
  })

  it('falls back to GoTrue when caches.default fails or is unavailable', async () => {
    cache.match.mockRejectedValueOnce(new Error('cache unavailable'))
    cache.put.mockRejectedValueOnce(new Error('cache unavailable'))
    const key = jwksCacheKey(new Request(JWKS_URL), 'v-fallback')!
    const { ctx, pending } = executionContext()

    const response = await cachedJwks(key, ctx, async () => new Response(JWKS_BODY))
    await expect(Promise.all(pending)).resolves.toBeDefined()
    expect(await response.text()).toBe(JWKS_BODY)
  })
})

describe('cachedJwks in real workerd (Miniflare)', () => {
  let mf: Miniflare

  beforeAll(async () => {
    const jwksCachePath = resolve(import.meta.dirname, '../cloudflare_workers/gotrue/jwks_cache.ts')
    const bundled = await build({
      stdin: {
        contents: `
          import { DurableObject } from 'cloudflare:workers'
          import { cachedJwks, jwksCacheKey } from ${JSON.stringify(jwksCachePath)}

          let doCalls = 0

          export class FakeGoTrue extends DurableObject {
            async fetch(request) {
              const url = new URL(request.url)
              const mode = url.searchParams.get('mode') ?? 'ok'
              const delayMs = Number(url.searchParams.get('delay') ?? '40')
              if (delayMs > 0)
                await new Promise(resolve => setTimeout(resolve, delayMs))
              if (mode === 'error503') {
                return new Response('unavailable', { status: 503, headers: { 'content-type': 'text/plain' } })
              }
              if (mode === 'invalidJson') {
                return new Response('<html>bad gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } })
              }
              if (mode === 'emptyKeys') {
                return new Response('{"keys":[]}', { status: 200, headers: { 'content-type': 'application/json' } })
              }
              const version = url.searchParams.get('version') ?? 'v1'
              return new Response(JSON.stringify({ keys: [{ kid: 'kid-' + version, kty: 'EC' }] }), {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  'set-cookie': 'go=secret',
                  'vary': '*',
                  'cache-control': 'private, no-store',
                },
              })
            }
          }

          export default {
            async fetch(request, env, ctx) {
              const url = new URL(request.url)
              if (url.pathname === '/__stats')
                return Response.json({ doCalls })
              if (url.pathname === '/__reset') {
                doCalls = 0
                return Response.json({ ok: true })
              }
              const version = url.searchParams.get('version') ?? 'v1'
              const toGoTrue = async () => {
                doCalls++
                const id = env.GOTRUE.idFromName('gotrue')
                return env.GOTRUE.get(id).fetch(request)
              }
              const key = jwksCacheKey(request, version)
              const effectiveCtx = url.searchParams.get('dropWaitUntil') === '1'
                ? { waitUntil() {}, passThroughOnException() {} }
                : ctx
              return key ? cachedJwks(key, effectiveCtx, toGoTrue) : toGoTrue()
            },
          }
        `,
        resolveDir: import.meta.dirname,
        loader: 'ts',
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      target: 'es2024',
      conditions: ['workerd', 'worker', 'import', 'default'],
      external: ['cloudflare:workers'],
      logLevel: 'silent',
    })

    const [output] = bundled.outputFiles ?? []
    if (!output)
      throw new Error('esbuild produced no output for workerd jwks test')

    const callerModule = `
      export default {
        async fetch(request, env) {
          const url = new URL(request.url)
          const target = url.searchParams.get('target')
          const abortAfterMs = Number(url.searchParams.get('abortAfterMs') ?? '0')
          if (!target)
            return new Response('missing target', { status: 400 })
          if (abortAfterMs > 0) {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), abortAfterMs)
            try {
              return await env.GOTRUE_WORKER.fetch(target, { signal: controller.signal })
            }
            catch (err) {
              return Response.json({ aborted: true, message: String(err) }, { status: 499 })
            }
            finally {
              clearTimeout(timer)
            }
          }
          return env.GOTRUE_WORKER.fetch(target)
        },
      }
    `

    mf = new Miniflare({
      workers: [
        {
          config: {
            name: 'gotrue-jwks-test',
            compatibilityDate: COMPATIBILITY_DATE,
            compatibilityFlags: ['nodejs_compat'],
            manifest: {
              mainModule: 'worker.mjs',
              modules: { 'worker.mjs': { type: 'esm', contents: output.text } },
            },
            exports: {
              FakeGoTrue: { type: 'durable-object', storage: 'sqlite' },
            },
            env: {
              GOTRUE: { type: 'durable-object', worker: 'gotrue-jwks-test', exportName: 'FakeGoTrue' },
            },
          },
          // Match zoneless production where caches.default no-ops.
          dev: { cacheAPI: false },
        },
        {
          config: {
            name: 'gotrue-jwks-caller',
            compatibilityDate: COMPATIBILITY_DATE,
            compatibilityFlags: ['nodejs_compat'],
            manifest: {
              mainModule: 'caller.mjs',
              modules: { 'caller.mjs': { type: 'esm', contents: callerModule } },
            },
            env: {
              GOTRUE_WORKER: { type: 'worker', worker: 'gotrue-jwks-test' },
            },
          },
        },
      ],
    })
    await mf.ready
  })

  afterAll(async () => {
    await mf?.dispose()
  })

  async function doCallCount(): Promise<number> {
    const res = await mf.dispatchFetch('http://gotrue.test/__stats')
    const data = await res.json() as { doCalls: number }
    return data.doCalls
  }

  it('coalesces 10 concurrent cold requests into 1 DO fetch with zero cross-request I/O errors and serves steady-state hits from isolate memory', async () => {
    await mf.dispatchFetch('http://gotrue.test/__reset')

    const concurrent = await Promise.all(
      Array.from({ length: 10 }, (_, i) => mf.dispatchFetch(`http://gotrue.test/.well-known/jwks.json?version=w-v1&delay=50&i=${i}`)),
    )
    for (const res of concurrent) {
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/json')
      expect(res.headers.get('cache-control')).toBe('public, max-age=600')
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(res.headers.get('vary')).toBeNull()
      expect(await res.json()).toEqual({ keys: [{ kid: 'kid-w-v1', kty: 'EC' }] })
    }
    expect(await doCallCount()).toBe(1)

    // Subsequent sequential hits come straight from isolate memory with 0 DO calls.
    for (let i = 0; i < 5; i++) {
      const hit = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-v1&delay=50')
      expect(hit.status).toBe(200)
      expect(await hit.json()).toEqual({ keys: [{ kid: 'kid-w-v1', kty: 'EC' }] })
    }
    expect(await doCallCount()).toBe(1)

    // Version rotation invalidates immediately.
    const rotated = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-v2&delay=10')
    expect(rotated.status).toBe(200)
    expect(await rotated.json()).toEqual({ keys: [{ kid: 'kid-w-v2', kty: 'EC' }] })
    expect(await doCallCount()).toBe(2)
  })

  it('never caches 503, invalid JSON, or empty keys in workerd and recovers cleanly', async () => {
    await mf.dispatchFetch('http://gotrue.test/__reset')

    const errResponses = await Promise.all(
      Array.from({ length: 3 }, () => mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-err&mode=error503&delay=20')),
    )
    for (const res of errResponses) {
      expect(res.status).toBe(503)
      expect(await res.text()).toBe('unavailable')
    }
    expect(await doCallCount()).toBe(1)

    const badJson = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-err&mode=invalidJson&delay=5')
    expect(badJson.status).toBe(200)
    expect(await badJson.text()).toBe('<html>bad gateway</html>')
    expect(await doCallCount()).toBe(2)

    const emptyKeys = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-err&mode=emptyKeys&delay=5')
    expect(emptyKeys.status).toBe(200)
    expect(await emptyKeys.json()).toEqual({ keys: [] })
    expect(await doCallCount()).toBe(3)

    const recovered = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-err&mode=ok&delay=5')
    expect(recovered.status).toBe(200)
    expect(await recovered.json()).toEqual({ keys: [{ kid: 'kid-w-err', kty: 'EC' }] })
    expect(await doCallCount()).toBe(4)

    // Now cached in isolate memory.
    const cachedHit = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-err&mode=error503&delay=5')
    expect(cachedHit.status).toBe(200)
    expect(await cachedHit.json()).toEqual({ keys: [{ kid: 'kid-w-err', kty: 'EC' }] })
    expect(await doCallCount()).toBe(4)
  })

  it('recovers concurrent followers and subsequent requests when a leader request context ends in workerd', async () => {
    const caller = await mf.getWorker('gotrue-jwks-caller')

    // 1. Concurrent followers waiting on a leader whose request context is destroyed mid-flight.
    await mf.dispatchFetch('http://gotrue.test/__reset')
    const leaderTarget = encodeURIComponent('http://gotrue.test/.well-known/jwks.json?version=w-cancel-concurrent&delay=300&dropWaitUntil=1')
    const abortedLeader = caller.fetch(`http://caller.test/?target=${leaderTarget}&abortAfterMs=40`)

    // Wait briefly so the leader has entered inFlight and reached the DO.
    await new Promise(resolveFn => setTimeout(resolveFn, 15))
    expect(await doCallCount()).toBe(1)

    const followerTarget = encodeURIComponent('http://gotrue.test/.well-known/jwks.json?version=w-cancel-concurrent&delay=20')
    const followers = await Promise.all(
      Array.from({ length: 4 }, (_, i) => caller.fetch(`http://caller.test/?target=${followerTarget}&i=${i}`)),
    )
    const leaderRes = await abortedLeader
    expect(leaderRes.status).toBe(499)

    for (const res of followers) {
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ keys: [{ kid: 'kid-w-cancel-concurrent', kty: 'EC' }] })
    }
    // 1 aborted leader + 1 deduplicated retry shared by all 4 followers.
    expect(await doCallCount()).toBe(2)

    // Subsequent hit is served from L1 isolate cache.
    const warmHit = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-cancel-concurrent&delay=20')
    expect(warmHit.status).toBe(200)
    expect(await warmHit.json()).toEqual({ keys: [{ kid: 'kid-w-cancel-concurrent', kty: 'EC' }] })
    expect(await doCallCount()).toBe(2)

    // 2. Subsequent request arriving AFTER a leader's context already ended (no concurrent followers).
    await mf.dispatchFetch('http://gotrue.test/__reset')
    const seqLeaderTarget = encodeURIComponent('http://gotrue.test/.well-known/jwks.json?version=w-cancel-seq&delay=300&dropWaitUntil=1')
    const seqLeaderRes = await caller.fetch(`http://caller.test/?target=${seqLeaderTarget}&abortAfterMs=30`)
    expect(seqLeaderRes.status).toBe(499)
    expect(await doCallCount()).toBe(1)

    await new Promise(resolveFn => setTimeout(resolveFn, 40))

    const recovered = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-cancel-seq&delay=10')
    expect(recovered.status).toBe(200)
    expect(await recovered.json()).toEqual({ keys: [{ kid: 'kid-w-cancel-seq', kty: 'EC' }] })
    expect(await doCallCount()).toBe(2)

    const seqWarmHit = await mf.dispatchFetch('http://gotrue.test/.well-known/jwks.json?version=w-cancel-seq&delay=10')
    expect(seqWarmHit.status).toBe(200)
    expect(await seqWarmHit.json()).toEqual({ keys: [{ kid: 'kid-w-cancel-seq', kty: 'EC' }] })
    expect(await doCallCount()).toBe(2)
  })
})
