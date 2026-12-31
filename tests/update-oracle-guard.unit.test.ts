import { createHash, createHmac } from 'node:crypto'
import type { Context } from 'hono'
import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getUpdateEnumerationHashCacheStatsForTests,
  hashUpdateEnumerationAppId,
  isUpdateEnumerationLimited,
  recordUpdateEnumerationMiss,
  resetUpdateEnumerationMemoryForTests,
  UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES,
  UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH,
  UPDATE_ENUMERATION_HMAC_KEY_CACHE_MAX_ENTRIES,
  updateEnumerationLimitedResponse,
} from '../backend/functions/_backend/plugin_runtime/utils/updateOracleGuard.ts'

type CacheKey = Request | string

function cacheKeyToString(key: CacheKey) {
  return typeof key === 'string' ? key : key.url
}

function createMemoryCache() {
  const store = new Map<string, Response>()
  return {
    match: vi.fn(async (key: CacheKey) => store.get(cacheKeyToString(key))?.clone()),
    put: vi.fn(async (key: CacheKey, response: Response) => {
      store.set(cacheKeyToString(key), response.clone())
    }),
  }
}

function createGuardApp() {
  const app = new Hono()
  app.post('/updates', async (c) => {
    const body = await c.req.json<{ app_id: string }>()
    if (body.app_id === 'com.real.app')
      return c.json({ status: 'known' })

    const limit = await recordUpdateEnumerationMiss(c, body.app_id)
    if (limit.limited)
      return updateEnumerationLimitedResponse(c, limit.resetAt)

    return c.json({ status: 'recorded' })
  })
  app.post('/limited', async (c) => {
    const limit = await isUpdateEnumerationLimited(c)
    if (limit.limited)
      return updateEnumerationLimitedResponse(c, limit.resetAt)

    return c.json({ status: 'not_limited' })
  })
  return app
}

describe('update enumeration guard', () => {
  let cache: ReturnType<typeof createMemoryCache>

  beforeEach(() => {
    resetUpdateEnumerationMemoryForTests()
    cache = createMemoryCache()
    vi.stubGlobal('caches', {
      open: vi.fn(async () => cache),
    })
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_MISSES = '2'
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = 'test-secret'
  })

  afterEach(() => {
    resetUpdateEnumerationMemoryForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    delete process.env.RATE_LIMIT_UPDATE_ENUMERATION_MISSES
    delete process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET
  })

  it('blocks missing app checks after distinct misses reach the configured limit', async () => {
    const app = createGuardApp()
    const headers = {
      'Content-Type': 'application/json',
      'cf-connecting-ip': '203.0.113.10',
    }

    const first = await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.first' }),
    }))
    expect(first.status).toBe(200)

    const blocked = await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.second' }),
    }))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Cache-Control')).toBe('private, no-store')
    const retryAfter = Number.parseInt(blocked.headers.get('Retry-After') || '0', 10)
    expect(retryAfter).toBeGreaterThan(0)
    expect(retryAfter).toBeLessThanOrEqual(60 * 15)
    await expect(blocked.json()).resolves.toMatchObject({ error: 'on_premise_app' })
  })

  it('does not block known apps behind the same IP before they are validated as misses', async () => {
    const app = createGuardApp()
    const headers = {
      'Content-Type': 'application/json',
      'cf-connecting-ip': '203.0.113.12',
    }

    await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.first' }),
    }))
    await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.second' }),
    }))

    const known = await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.real.app' }),
    }))
    expect(known.status).toBe(200)
    await expect(known.json()).resolves.toMatchObject({ status: 'known' })
  })

  it('short-circuits already limited IPs before recording another app ID', async () => {
    const app = createGuardApp()
    const headers = {
      'Content-Type': 'application/json',
      'cf-connecting-ip': '203.0.113.13',
    }

    await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.first' }),
    }))
    await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.second' }),
    }))

    const blocked = await app.fetch(new Request('http://localhost/limited', {
      method: 'POST',
      headers,
    }))
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Cache-Control')).toBe('private, no-store')
    await expect(blocked.json()).resolves.toMatchObject({ error: 'on_premise_app' })
  })

  it('checks bounded miss slots instead of scanning legacy buckets', async () => {
    const app = createGuardApp()
    const headers = {
      'Content-Type': 'application/json',
      'cf-connecting-ip': '203.0.113.14',
    }

    await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.missing.single-bucket' }),
    }))

    const cacheReads = cache.match.mock.calls.map(([key]) => cacheKeyToString(key))
    const slotReads = cacheReads.filter(key => key.includes('/rate-limit/update-enumeration/slot'))
    const legacyBucketReads = cacheReads.filter(key => key.includes('/rate-limit/update-enumeration/bucket'))
    expect(slotReads).toHaveLength(8)
    expect(legacyBucketReads).toHaveLength(0)
  })

  it('does not increase the distinct miss count for repeated app IDs', async () => {
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_MISSES = '3'
    const app = createGuardApp()
    const headers = {
      'Content-Type': 'application/json',
      'cf-connecting-ip': '203.0.113.11',
    }

    for (let i = 0; i < 3; i++) {
      const response = await app.fetch(new Request('http://localhost/updates', {
        method: 'POST',
        headers,
        body: JSON.stringify({ app_id: 'com.same.missing' }),
      }))
      expect(response.status).toBe(200)
    }

    const nextMiss = await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.other.missing' }),
    }))
    expect(nextMiss.status).toBe(200)
  })

  it('produces bit-identical HMAC-SHA256 and SHA-256 hashes and caches CryptoKey and digest', async () => {
    const makeCtx = (secret?: string) => {
      if (secret === undefined)
        delete process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET
      else
        process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = secret
      return {
        env: secret === undefined ? {} : { RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET: secret },
      } as unknown as Context
    }

    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
    const signSpy = vi.spyOn(crypto.subtle, 'sign')

    const secret = 'parity-test-secret'
    const expected = createHmac('sha256', secret).update('com.example.parity').digest('hex')

    const first = await hashUpdateEnumerationAppId(makeCtx(secret), '  Com.Example.Parity  ')
    const second = await hashUpdateEnumerationAppId(makeCtx(secret), 'com.example.parity')
    expect(first).toBe(expected)
    expect(second).toBe(expected)
    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(1)

    // Another appId with the same secret reuses the cached CryptoKey.
    const otherExpected = createHmac('sha256', secret).update('com.example.other').digest('hex')
    const other = await hashUpdateEnumerationAppId(makeCtx(secret), 'com.example.other')
    expect(other).toBe(otherExpected)
    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(2)

    // Unkeyed SHA-256 fallback matches reference digest and does not collide with HMAC.
    const unkeyedExpected = createHash('sha256').update('com.example.parity').digest('hex')
    const unkeyedFirst = await hashUpdateEnumerationAppId(makeCtx(), 'com.example.parity')
    const unkeyedSecond = await hashUpdateEnumerationAppId(makeCtx(), '  COM.EXAMPLE.PARITY ')
    expect(unkeyedFirst).toBe(unkeyedExpected)
    expect(unkeyedSecond).toBe(unkeyedExpected)
    expect(unkeyedFirst).not.toBe(first)
  })

  it('isolates cached hashes across secret rotations and delimiter-boundary inputs', async () => {
    const makeCtx = (secret: string) => {
      process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = secret
      return {
        env: { RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET: secret },
      } as unknown as Context
    }

    const hashA = await hashUpdateEnumerationAppId(makeCtx('secret-alpha'), 'com.shared.app')
    const hashB = await hashUpdateEnumerationAppId(makeCtx('secret-beta'), 'com.shared.app')
    expect(hashA).toBe(createHmac('sha256', 'secret-alpha').update('com.shared.app').digest('hex'))
    expect(hashB).toBe(createHmac('sha256', 'secret-beta').update('com.shared.app').digest('hex'))
    expect(hashA).not.toBe(hashB)

    // Returning to secret-alpha hits its isolated hash entry without colliding with secret-beta.
    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    expect(await hashUpdateEnumerationAppId(makeCtx('secret-alpha'), 'com.shared.app')).toBe(hashA)
    expect(signSpy).not.toHaveBeenCalled()

    // Delimiter-boundary pairs must never collide.
    const boundary1 = await hashUpdateEnumerationAppId(makeCtx('a:b'), 'c')
    const boundary2 = await hashUpdateEnumerationAppId(makeCtx('a'), 'b:c')
    expect(boundary1).toBe(createHmac('sha256', 'a:b').update('c').digest('hex'))
    expect(boundary2).toBe(createHmac('sha256', 'a').update('b:c').digest('hex'))
    expect(boundary1).not.toBe(boundary2)

    // Rotating through more secrets than the key cache cap evicts oldest keys and still stays accurate.
    const totalSecrets = UPDATE_ENUMERATION_HMAC_KEY_CACHE_MAX_ENTRIES + 4
    for (let i = 0; i < totalSecrets; i++) {
      const secret = `rotated-secret-${i}`
      const digest = await hashUpdateEnumerationAppId(makeCtx(secret), 'com.rotated.app')
      expect(digest).toBe(createHmac('sha256', secret).update('com.rotated.app').digest('hex'))
    }
    expect(getUpdateEnumerationHashCacheStatsForTests().hmacKeyCacheSize).toBe(UPDATE_ENUMERATION_HMAC_KEY_CACHE_MAX_ENTRIES)

    // Re-using an evicted secret re-imports cleanly and yields the exact same HMAC.
    const reimported = await hashUpdateEnumerationAppId(makeCtx('rotated-secret-0'), 'com.rotated.app')
    expect(reimported).toBe(createHmac('sha256', 'rotated-secret-0').update('com.rotated.app').digest('hex'))
    expect(getUpdateEnumerationHashCacheStatsForTests().hmacKeyCacheSize).toBe(UPDATE_ENUMERATION_HMAC_KEY_CACHE_MAX_ENTRIES)
  })

  it('enforces a strict LRU eviction cap on cached app_id hashes', async () => {
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = 'lru-secret'
    const ctx = {
      env: { RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET: 'lru-secret' },
    } as unknown as Context

    // Seed entry 0 and entry 1, then refresh entry 0 before overflowing the cap.
    const firstHash = await hashUpdateEnumerationAppId(ctx, 'com.lru.app.0')
    const secondHash = await hashUpdateEnumerationAppId(ctx, 'com.lru.app.1')

    const total = UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES + 50
    for (let i = 2; i < total; i++) {
      if (i === UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES - 1) {
        // Touch entry 0 so it becomes most-recently-used while entry 1 stays oldest.
        await hashUpdateEnumerationAppId(ctx, 'com.lru.app.0')
      }
      await hashUpdateEnumerationAppId(ctx, `com.lru.app.${i}`)
    }

    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES)

    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    // Entry 0 was refreshed and must still be cached (0 sign calls).
    expect(await hashUpdateEnumerationAppId(ctx, 'com.lru.app.0')).toBe(firstHash)
    expect(signSpy).not.toHaveBeenCalled()

    // Entry 1 was evicted and must recompute the exact same hash (1 sign call).
    expect(await hashUpdateEnumerationAppId(ctx, 'com.lru.app.1')).toBe(secondHash)
    expect(signSpy).toHaveBeenCalledTimes(1)
    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES)
  })

  it('skips repeated WebCrypto work on warm on-prem misses and already-limited IPs', async () => {
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_MISSES = '2'
    const app = createGuardApp()
    const headers = {
      'Content-Type': 'application/json',
      'cf-connecting-ip': '203.0.113.55',
    }

    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
    const signSpy = vi.spyOn(crypto.subtle, 'sign')

    for (let i = 0; i < 10; i++) {
      const res = await app.fetch(new Request('http://localhost/updates', {
        method: 'POST',
        headers,
        body: JSON.stringify({ app_id: 'com.onprem.repeat' }),
      }))
      expect(res.status).toBe(200)
    }

    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(1)

    // Trigger IP ban with a second distinct app_id.
    const banned = await app.fetch(new Request('http://localhost/updates', {
      method: 'POST',
      headers,
      body: JSON.stringify({ app_id: 'com.onprem.second' }),
    }))
    expect(banned.status).toBe(429)
    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(2)

    // Subsequent misses from the already-banned IP return 429 without hashing or polluting LRU.
    const cacheSizeBeforeFlood = getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize
    for (let i = 0; i < 5; i++) {
      const res = await app.fetch(new Request('http://localhost/updates', {
        method: 'POST',
        headers,
        body: JSON.stringify({ app_id: `com.flood.probe.${i}` }),
      }))
      expect(res.status).toBe(429)
    }
    expect(signSpy).toHaveBeenCalledTimes(2)
    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(cacheSizeBeforeFlood)
  })

  it('skips caching oversized app_id hashes while still returning exact digests', async () => {
    const makeCtx = (secret?: string) => {
      if (secret === undefined)
        delete process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET
      else
        process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = secret
      return {
        env: secret === undefined ? {} : { RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET: secret },
      } as unknown as Context
    }

    const secret = 'oversized-secret'
    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    const digestSpy = vi.spyOn(crypto.subtle, 'digest')

    // Exactly at the limit is cached normally.
    const maxLenAppId = `com.${'a'.repeat(UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH - 4)}`
    expect(maxLenAppId.length).toBe(UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH)
    const maxLenExpected = createHmac('sha256', secret).update(maxLenAppId).digest('hex')
    expect(await hashUpdateEnumerationAppId(makeCtx(secret), maxLenAppId)).toBe(maxLenExpected)
    expect(await hashUpdateEnumerationAppId(makeCtx(secret), maxLenAppId)).toBe(maxLenExpected)
    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(1)
    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(1)

    // Above the limit computes exact HMAC without inserting into the LRU, while reusing CryptoKey.
    const oversizedAppId = `com.${'b'.repeat(UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH - 3)}`
    expect(oversizedAppId.length).toBe(UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH + 1)
    const oversizedExpected = createHmac('sha256', secret).update(oversizedAppId).digest('hex')
    expect(await hashUpdateEnumerationAppId(makeCtx(secret), `  ${oversizedAppId.toUpperCase()}  `)).toBe(oversizedExpected)
    expect(await hashUpdateEnumerationAppId(makeCtx(secret), oversizedAppId)).toBe(oversizedExpected)
    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(1)
    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(signSpy).toHaveBeenCalledTimes(3)

    // Above the limit in unkeyed SHA-256 fallback mode also skips caching and returns exact digest.
    const oversizedUnkeyedExpected = createHash('sha256').update(oversizedAppId).digest('hex')
    expect(await hashUpdateEnumerationAppId(makeCtx(), oversizedAppId)).toBe(oversizedUnkeyedExpected)
    expect(await hashUpdateEnumerationAppId(makeCtx(), oversizedAppId)).toBe(oversizedUnkeyedExpected)
    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(1)
    expect(digestSpy).toHaveBeenCalledTimes(2)
  })

  it('evicts cached HMAC key entry after importKey rejects so a subsequent call re-imports and succeeds', async () => {
    const secret = 'transient-import-failure-secret'
    process.env.RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET = secret
    const ctx = {
      env: { RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET: secret },
    } as unknown as Context

    const importSpy = vi.spyOn(crypto.subtle, 'importKey')
      .mockRejectedValueOnce(new Error('transient importKey failure'))

    // Both concurrent callers share the rejected import promise and reject cleanly.
    const [firstResult, secondResult] = await Promise.allSettled([
      hashUpdateEnumerationAppId(ctx, 'com.example.first'),
      hashUpdateEnumerationAppId(ctx, 'com.example.second'),
    ])
    expect(firstResult.status).toBe('rejected')
    expect(secondResult.status).toBe('rejected')
    expect(importSpy).toHaveBeenCalledTimes(1)
    expect(getUpdateEnumerationHashCacheStatsForTests().hmacKeyCacheSize).toBe(0)
    expect(getUpdateEnumerationHashCacheStatsForTests().appIdHashCacheSize).toBe(0)

    // Next call re-imports the key cleanly and produces the exact HMAC digest.
    const expected = createHmac('sha256', secret).update('com.example.retry').digest('hex')
    const recovered = await hashUpdateEnumerationAppId(ctx, 'com.example.retry')
    expect(recovered).toBe(expected)
    expect(importSpy).toHaveBeenCalledTimes(2)
    expect(getUpdateEnumerationHashCacheStatsForTests().hmacKeyCacheSize).toBe(1)

    // Subsequent call reuses the recovered cached key without another import.
    expect(await hashUpdateEnumerationAppId(ctx, 'com.example.retry')).toBe(expected)
    expect(importSpy).toHaveBeenCalledTimes(2)
  })
})
