import type { ServingPolicy } from '../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'
import { Buffer } from 'node:buffer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
