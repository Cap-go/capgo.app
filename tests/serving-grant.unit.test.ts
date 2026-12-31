import type { ServingPolicy } from '../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'
import { Buffer } from 'node:buffer'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'
import {
  issueServingGrant,
  SERVING_GRANT_LIFETIME_SECONDS,
  SERVING_GRANT_QUERY_PARAM,
  servingGrantMask,
  verifyServingGrant,
} from '../backend/functions/_backend/plugin_runtime/utils/servingGrant.ts'
import { SERVING_REGIONS } from '../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'

const cryptoCounters = vi.hoisted(() => ({
  createHmacCalls: 0,
  timingSafeEqualCalls: 0,
}))

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  return {
    ...actual,
    createHmac: ((...args: Parameters<typeof actual.createHmac>) => {
      cryptoCounters.createHmacCalls++
      return actual.createHmac(...args)
    }) as typeof actual.createHmac,
    timingSafeEqual: ((...args: Parameters<typeof actual.timingSafeEqual>) => {
      cryptoCounters.timingSafeEqualCalls++
      return actual.timingSafeEqual(...args)
    }) as typeof actual.timingSafeEqual,
  }
})

const STEP_SECONDS = 3600
const REPO_ROOT = resolve(import.meta.dirname, '..')

function ctxWithSecret(secret?: string) {
  return { env: secret === undefined ? {} : { SERVING_REGION_SIGNING_KEY: secret } } as never
}

/** Reference WebCrypto HMAC-SHA256 implementation matching the original wire format. */
async function referenceWebCryptoGrant(secret: string, appId: string, policy: ServingPolicy, now: number): Promise<string> {
  const mask = servingGrantMask(policy)
  const expires = Math.ceil((now / 1000 + SERVING_GRANT_LIFETIME_SECONDS) / STEP_SECONDS) * STEP_SECONDS
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`sg1\n${appId}\n${mask}\n${expires}`))
  const sig = btoa(String.fromCharCode(...new Uint8Array(mac, 0, 16)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  return `${mask}.${expires}.${sig}`
}

beforeEach(() => {
  cryptoCounters.createHmacCalls = 0
  cryptoCounters.timingSafeEqualCalls = 0
})

describe('servingGrant parity with reference WebCrypto HMAC', () => {
  it('matches reference WebCrypto output byte-for-byte across regions, modes, UTF-8 inputs, and step boundaries', async () => {
    const cases: Array<{ secret: string, appId: string, policy: ServingPolicy, now: number }> = [
      {
        secret: 'parity-secret-ascii-0123456789abcdef',
        appId: 'com.example.parity',
        policy: { regions: [...SERVING_REGIONS], mode: 'route' },
        now: Date.UTC(2026, 10, 28, 12, 0, 0),
      },
      {
        secret: 'parity-secret-ascii-0123456789abcdef',
        appId: 'com.example.parity',
        policy: { regions: [...SERVING_REGIONS], mode: 'block' },
        now: Date.UTC(2026, 10, 28, 12, 0, 0) + 1,
      },
      {
        secret: 'parity-secret-unicode-clé-秘密-0123456789abcdef',
        appId: 'com.example.üñîçødé-app',
        policy: { regions: ['EU', 'HK', 'AS_JAPAN'], mode: 'block' },
        now: Date.UTC(2026, 10, 28, 12, 59, 59, 999),
      },
      {
        secret: 'long-secret-'.repeat(12),
        appId: 'com.example.boundary',
        policy: { regions: ['NA'], mode: 'route' },
        now: Date.UTC(2026, 10, 28, 13, 0, 0),
      },
    ]

    for (const region of SERVING_REGIONS) {
      cases.push({
        secret: 'parity-secret-per-region-0123456789abcdef',
        appId: `com.example.region.${region.toLowerCase()}`,
        policy: { regions: [region], mode: 'block' },
        now: Date.UTC(2026, 10, 28, 15, 30, 0),
      })
    }

    for (const item of cases) {
      const expected = await referenceWebCryptoGrant(item.secret, item.appId, item.policy, item.now)
      const actual = await issueServingGrant(ctxWithSecret(item.secret), item.appId, item.policy, item.now)
      expect(actual).toBe(expected)

      const verified = await verifyServingGrant(ctxWithSecret(item.secret), item.appId, actual, item.now)
      expect(verified).toEqual({
        regions: SERVING_REGIONS.filter(r => item.policy.regions.includes(r)),
        mode: item.policy.regions.length === SERVING_REGIONS.length && item.policy.mode === 'route' ? 'route' : 'block',
      })
    }
  })

  it('produces identical grants and shares cache regardless of region ordering', async () => {
    const secret = 'region-order-secret-0123456789abcdef'
    const c = ctxWithSecret(secret)
    const now = Date.UTC(2026, 10, 28, 10, 15, 0)

    const first = await issueServingGrant(c, 'com.example.order', { regions: ['HK', 'EU', 'NA'], mode: 'block' }, now)
    expect(cryptoCounters.createHmacCalls).toBe(1)

    const second = await issueServingGrant(c, 'com.example.order', { regions: ['NA', 'HK', 'EU'], mode: 'block' }, now + 60_000)
    expect(second).toBe(first)
    expect(cryptoCounters.createHmacCalls).toBe(1)
  })
})

describe('servingGrant isolate caching and step quantization', () => {
  it('reuses cached issued grants within the same 1-hour step and recomputes on the next step', async () => {
    const secret = 'isolate-cache-step-secret-0123456789ab'
    const c = ctxWithSecret(secret)
    const policy: ServingPolicy = { regions: ['EU', 'NA'], mode: 'block' }
    const startOfHour = Date.UTC(2026, 10, 28, 14, 0, 1)

    const g1 = await issueServingGrant(c, 'com.example.cached', policy, startOfHour)
    const g2 = await issueServingGrant(c, 'com.example.cached', policy, startOfHour + 1800_000)
    const g3 = await issueServingGrant(c, 'com.example.cached', policy, startOfHour + 3598_000)

    expect(g1).toBeTruthy()
    expect(g2).toBe(g1)
    expect(g3).toBe(g1)
    expect(cryptoCounters.createHmacCalls).toBe(1)

    // Stepping past the 1-hour quantization boundary triggers a fresh HMAC.
    const nextHour = await issueServingGrant(c, 'com.example.cached', policy, startOfHour + 3600_000)
    expect(nextHour).toBeTruthy()
    expect(nextHour).not.toBe(g1)
    expect(Number(nextHour!.split('.')[1]) - Number(g1!.split('.')[1])).toBe(STEP_SECONDS)
    expect(cryptoCounters.createHmacCalls).toBe(2)
  })

  it('isolates issued and verified caches across rotated secrets', async () => {
    const secretA = 'rotation-secret-A-0123456789abcdefgh'
    const secretB = 'rotation-secret-B-0123456789abcdefgh'
    const now = Date.UTC(2026, 10, 28, 16, 20, 0)
    const policy: ServingPolicy = { regions: ['EU'], mode: 'block' }

    const grantA = await issueServingGrant(ctxWithSecret(secretA), 'com.example.rotate', policy, now)
    const grantB = await issueServingGrant(ctxWithSecret(secretB), 'com.example.rotate', policy, now)

    expect(grantA).toBeTruthy()
    expect(grantB).toBeTruthy()
    expect(grantB).not.toBe(grantA)
    expect(cryptoCounters.createHmacCalls).toBe(2)

    expect(await verifyServingGrant(ctxWithSecret(secretA), 'com.example.rotate', grantA, now)).toEqual(policy)
    expect(await verifyServingGrant(ctxWithSecret(secretB), 'com.example.rotate', grantA, now)).toBeNull()
    expect(await verifyServingGrant(ctxWithSecret(secretA), 'com.example.rotate', grantB, now)).toBeNull()
    expect(await verifyServingGrant(ctxWithSecret(secretB), 'com.example.rotate', grantB, now)).toEqual(policy)
  })

  it('returns null without crypto work when signing key is missing or shorter than 32 chars', async () => {
    const policy: ServingPolicy = { regions: ['EU'], mode: 'block' }
    const now = Date.UTC(2026, 10, 28, 16, 0, 0)
    const validGrant = await referenceWebCryptoGrant('valid-32-char-secret-0123456789ab', 'com.example.nokey', policy, now)
    vi.stubEnv('SERVING_REGION_SIGNING_KEY', undefined)
    try {
      expect(await issueServingGrant(ctxWithSecret(undefined), 'com.example.nokey', policy, now)).toBeNull()
      expect(await issueServingGrant(ctxWithSecret('short-key-only-31-characters-12'), 'com.example.nokey', policy, now)).toBeNull()
      expect(await verifyServingGrant(ctxWithSecret(undefined), 'com.example.nokey', validGrant, now)).toBeNull()
      expect(await verifyServingGrant(ctxWithSecret('short-key-only-31-characters-12'), 'com.example.nokey', validGrant, now)).toBeNull()
      expect(cryptoCounters.createHmacCalls).toBe(0)
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('servingGrant cache bound eviction', () => {
  it('caps the issued cache at 4,096 entries per secret and evicts the oldest entry', async () => {
    const secret = 'eviction-issued-4096-secret-0123456789'
    const c = ctxWithSecret(secret)
    const policy: ServingPolicy = { regions: ['NA'], mode: 'block' }
    const now = Date.UTC(2026, 10, 28, 18, 10, 0)

    let firstGrant: string | null = null
    for (let i = 0; i < 4096; i++) {
      const grant = await issueServingGrant(c, `com.example.evict.${i}`, policy, now)
      if (i === 0)
        firstGrant = grant
    }
    expect(cryptoCounters.createHmacCalls).toBe(4096)

    // Entry 0 is still cached before inserting the 4,097th entry.
    expect(await issueServingGrant(c, 'com.example.evict.0', policy, now)).toBe(firstGrant)
    expect(cryptoCounters.createHmacCalls).toBe(4096)

    // Inserting entry 4,096 evicts the oldest entry (entry 0), keeping entry 1 warm.
    await issueServingGrant(c, 'com.example.evict.4096', policy, now)
    expect(cryptoCounters.createHmacCalls).toBe(4097)

    await issueServingGrant(c, 'com.example.evict.1', policy, now)
    expect(cryptoCounters.createHmacCalls).toBe(4097)

    // Re-issuing evicted entry 0 recomputes the exact same deterministic grant.
    expect(await issueServingGrant(c, 'com.example.evict.0', policy, now)).toBe(firstGrant)
    expect(cryptoCounters.createHmacCalls).toBe(4098)
  })

  it('caps cached signing keys at 16 entries and evicts the oldest secret', async () => {
    const policy: ServingPolicy = { regions: ['EU'], mode: 'block' }
    const now = Date.UTC(2026, 10, 28, 19, 10, 0)
    const secrets = Array.from({ length: 17 }, (_, i) => `key-cap-secret-${String(i).padStart(2, '0')}-0123456789abcdef`)

    const firstGrant = await issueServingGrant(ctxWithSecret(secrets[0]), 'com.example.keycap', policy, now)
    for (let i = 1; i < 16; i++)
      await issueServingGrant(ctxWithSecret(secrets[i]), 'com.example.keycap', policy, now)
    expect(cryptoCounters.createHmacCalls).toBe(16)

    // Secret 0 is still cached when 16 secrets are present.
    expect(await issueServingGrant(ctxWithSecret(secrets[0]), 'com.example.keycap', policy, now)).toBe(firstGrant)
    expect(cryptoCounters.createHmacCalls).toBe(16)

    // Secret 16 evicts oldest secret (secret 0) while secret 1 stays cached.
    await issueServingGrant(ctxWithSecret(secrets[16]), 'com.example.keycap', policy, now)
    expect(cryptoCounters.createHmacCalls).toBe(17)

    await issueServingGrant(ctxWithSecret(secrets[1]), 'com.example.keycap', policy, now)
    expect(cryptoCounters.createHmacCalls).toBe(17)

    // Re-calling evicted secret 0 re-imports its buffer and recomputes into a fresh per-secret cache.
    expect(await issueServingGrant(ctxWithSecret(secrets[0]), 'com.example.keycap', policy, now)).toBe(firstGrant)
    expect(cryptoCounters.createHmacCalls).toBe(18)
  })

  it('caps the verified cache at 4,096 entries per secret and evicts the oldest entry without clearing warm ones', async () => {
    const secret = 'eviction-verified-4096-secret-01234567'
    const c = ctxWithSecret(secret)
    const policy: ServingPolicy = { regions: ['HK'], mode: 'block' }
    const now = Date.UTC(2026, 10, 28, 20, 10, 0)

    const grants: string[] = []
    for (let i = 0; i < 4097; i++)
      grants.push((await issueServingGrant(c, `com.example.ver.${i}`, policy, now))!)

    cryptoCounters.createHmacCalls = 0
    cryptoCounters.timingSafeEqualCalls = 0

    for (let i = 0; i < 4096; i++)
      expect(await verifyServingGrant(c, `com.example.ver.${i}`, grants[i], now)).toEqual(policy)
    expect(cryptoCounters.createHmacCalls).toBe(4096)
    expect(cryptoCounters.timingSafeEqualCalls).toBe(4096)

    // Grant 0 is warm before the 4,097th entry is verified.
    expect(await verifyServingGrant(c, 'com.example.ver.0', grants[0], now)).toEqual(policy)
    expect(cryptoCounters.createHmacCalls).toBe(4096)

    // Verifying entry 4,096 evicts entry 0 (oldest), while entry 1 stays warm.
    expect(await verifyServingGrant(c, 'com.example.ver.4096', grants[4096], now)).toEqual(policy)
    expect(cryptoCounters.createHmacCalls).toBe(4097)
    expect(cryptoCounters.timingSafeEqualCalls).toBe(4097)

    expect(await verifyServingGrant(c, 'com.example.ver.1', grants[1], now)).toEqual(policy)
    expect(cryptoCounters.createHmacCalls).toBe(4097)

    // Re-verifying evicted entry 0 re-checks HMAC + timingSafeEqual.
    expect(await verifyServingGrant(c, 'com.example.ver.0', grants[0], now)).toEqual(policy)
    expect(cryptoCounters.createHmacCalls).toBe(4098)
    expect(cryptoCounters.timingSafeEqualCalls).toBe(4098)
  })
})

describe('servingGrant expiration and invalid token rejection', () => {
  const secret = 'validation-edge-cases-secret-012345678'
  const c = ctxWithSecret(secret)
  const appId = 'com.example.validation'
  const policy: ServingPolicy = { regions: ['EU', 'NA'], mode: 'block' }

  it('enforces exact expiration and max-lifetime boundaries even after prior verification', async () => {
    const issuedAt = Date.UTC(2026, 10, 28, 12, 15, 0)
    const grant = (await issueServingGrant(c, appId, policy, issuedAt))!
    const expiresSeconds = Number(grant.split('.')[1])

    // Valid right at exact expiry second.
    expect(await verifyServingGrant(c, appId, grant, expiresSeconds * 1000)).toEqual(policy)
    // Rejected 1ms after expiry even though it was just verified and cached.
    expect(await verifyServingGrant(c, appId, grant, expiresSeconds * 1000 + 1)).toBeNull()

    // Valid right at max allowed future lifetime boundary.
    const maxFutureNow = (expiresSeconds - SERVING_GRANT_LIFETIME_SECONDS - STEP_SECONDS) * 1000
    expect(await verifyServingGrant(c, appId, grant, maxFutureNow)).toEqual(policy)
    // Rejected 1ms earlier (grant exceeds max lifetime).
    expect(await verifyServingGrant(c, appId, grant, maxFutureNow - 1)).toBeNull()
  })

  it('rejects malformed, tampered, non-canonical, and wrong-app tokens', async () => {
    const now = Date.UTC(2026, 10, 28, 12, 15, 0)
    const valid = (await issueServingGrant(c, appId, policy, now))!
    const [maskStr, expiresStr, sig] = valid.split('.')

    // Flip the first character of the signature.
    const flippedSig = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`
    // Alter the 22nd character's low 4 trailing base64url bits so raw decoded bytes match but canonical string does not.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const lastIdx = alphabet.indexOf(sig[21])
    const nonCanonicalSig = `${sig.slice(0, 21)}${alphabet[lastIdx ^ 1]}`
    expect(Buffer.from(nonCanonicalSig, 'base64url').equals(Buffer.from(sig, 'base64url'))).toBe(true)

    const invalidGrants: Array<string | null | undefined> = [
      null,
      undefined,
      '',
      'not-a-grant',
      `${maskStr}.${expiresStr}`,
      `${maskStr}.${expiresStr}.${sig}.extra`,
      `${maskStr}.${expiresStr}.${sig.slice(0, 21)}`,
      `${maskStr}.${expiresStr}.${sig}A`,
      `${maskStr}.${expiresStr}.${sig.slice(0, 20)}==`,
      `${maskStr}.${expiresStr}.${sig.slice(0, 21)}+`,
      `${maskStr}.${expiresStr}.${flippedSig}`,
      `${maskStr}.${expiresStr}.${nonCanonicalSig}`,
      `0.${expiresStr}.${sig}`,
      `9999.${expiresStr}.${sig}`,
      // Non-canonical mask: subset of regions without the restricted bit.
      `1.${expiresStr}.${sig}`,
    ]

    for (const candidate of invalidGrants)
      expect(await verifyServingGrant(c, appId, candidate, now), `expected null for ${String(candidate)}`).toBeNull()

    // Valid signature for a different appId is rejected.
    expect(await verifyServingGrant(c, 'com.example.other', valid, now)).toBeNull()
    expect(SERVING_GRANT_QUERY_PARAM).toBe('sg')
  })
})

describe('servingGrant in real workerd (Miniflare)', () => {
  it('issues and verifies grants across multiple requests with zero cross-request hazards and WebCrypto parity', async () => {
    const entry = `
      import { issueServingGrant, verifyServingGrant } from '${resolve(REPO_ROOT, 'backend/functions/_backend/plugin_runtime/utils/servingGrant.ts').replaceAll('\\', '\\\\')}';

      export default {
        async fetch(request, env) {
          const url = new URL(request.url);
          const c = { env };
          const appId = url.searchParams.get('appId') ?? 'com.example.workerd';
          const now = Number(url.searchParams.get('now'));
          if (url.pathname === '/issue') {
            const regions = (url.searchParams.get('regions') ?? 'EU,NA').split(',');
            const mode = url.searchParams.get('mode') ?? 'block';
            const grant = await issueServingGrant(c, appId, { regions, mode }, now);
            return Response.json({ grant });
          }
          if (url.pathname === '/verify') {
            const grant = url.searchParams.get('grant');
            const policy = await verifyServingGrant(c, appId, grant, now);
            return Response.json({ policy });
          }
          return new Response('not found', { status: 404 });
        },
      };
    `

    const bundled = await build({
      stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'ts' },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'neutral',
      target: 'es2024',
      conditions: ['workerd', 'worker', 'import', 'default'],
      mainFields: ['module', 'main'],
      external: ['node:*'],
      logLevel: 'silent',
    })

    const workerCode = bundled.outputFiles?.[0]?.text
    expect(workerCode).toBeTruthy()

    const secret = 'workerd-serving-grant-test-secret-32-chars'
    const mf = new Miniflare({
      workers: [{
        config: {
          name: 'serving-grant-workerd-test',
          compatibilityDate: COMPATIBILITY_DATE,
          compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
          manifest: {
            mainModule: 'worker.mjs',
            modules: {
              'worker.mjs': { type: 'esm', contents: workerCode! },
            },
          },
          env: {
            SERVING_REGION_SIGNING_KEY: { type: 'text', value: secret },
          },
        },
      }],
    })

    try {
      await mf.ready
      const now = Date.UTC(2026, 10, 28, 12, 30, 0)
      const expected = await referenceWebCryptoGrant(secret, 'com.example.workerd', { regions: ['EU', 'NA'], mode: 'block' }, now)

      // Fire multiple separate requests across the same isolate to exercise cross-request Buffer + Map/Set caches.
      const [r1, r2, r3] = await Promise.all([
        mf.dispatchFetch(`http://serving-grant.test/issue?appId=com.example.workerd&regions=EU,NA&mode=block&now=${now}`),
        mf.dispatchFetch(`http://serving-grant.test/issue?appId=com.example.workerd&regions=EU,NA&mode=block&now=${now + 120_000}`),
        mf.dispatchFetch(`http://serving-grant.test/issue?appId=com.example.workerd&regions=NA,EU&mode=block&now=${now + 600_000}`),
      ])

      const [j1, j2, j3] = await Promise.all([r1.json(), r2.json(), r3.json()]) as Array<{ grant: string }>
      expect(j1.grant).toBe(expected)
      expect(j2.grant).toBe(expected)
      expect(j3.grant).toBe(expected)

      const verifyOk = await mf.dispatchFetch(`http://serving-grant.test/verify?appId=com.example.workerd&grant=${encodeURIComponent(expected)}&now=${now}`)
      expect(await verifyOk.json()).toEqual({ policy: { regions: ['EU', 'NA'], mode: 'block' } })

      // Second verify hits the isolate verified cache across requests.
      const verifyWarm = await mf.dispatchFetch(`http://serving-grant.test/verify?appId=com.example.workerd&grant=${encodeURIComponent(expected)}&now=${now + 1000}`)
      expect(await verifyWarm.json()).toEqual({ policy: { regions: ['EU', 'NA'], mode: 'block' } })

      // Tampered grant is rejected.
      const tampered = `${expected.slice(0, -1)}${expected.endsWith('A') ? 'B' : 'A'}`
      const verifyBad = await mf.dispatchFetch(`http://serving-grant.test/verify?appId=com.example.workerd&grant=${encodeURIComponent(tampered)}&now=${now}`)
      expect(await verifyBad.json()).toEqual({ policy: null })
    }
    finally {
      await mf.dispose()
    }
  })
})
