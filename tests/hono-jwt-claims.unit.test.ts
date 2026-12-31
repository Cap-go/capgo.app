import type { Context } from 'hono'
import { sign } from 'hono/jwt'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Every environment, the local stack included, reaches GoTrue through the GOTRUE binding.
const ENV: Record<string, string> = { SUPABASE_URL: 'http://127.0.0.1:54321/', ENV_NAME: 'capgo_api-local', SUPABASE_ANON_KEY: 'anon-key-value' }
const JWKS_URL = 'https://gotrue/.well-known/jwks.json'
const USER_URL = 'https://gotrue/user'
const KID = 'current-kid'

vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>(),
  getEnv: (_c: unknown, key: string) => ENV[key] ?? '',
}))

const sessionResets = vi.hoisted(() => ({ run: vi.fn(), closeClient: vi.fn(async () => {}) }))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({})),
  closeClient: sessionResets.closeClient,
}))
vi.mock('../backend/functions/_backend/utils/queries.generated.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/queries.generated.ts')>(),
  getUserSessionsValidAfter: { run: sessionResets.run },
}))

type Jwk = JsonWebKey & { kid?: string, alg?: string }
let privateJwk: Jwk
let publicJwk: Jwk
let otherPrivateJwk: Jwk
let getClaimsFromJWT: typeof import('../backend/functions/_backend/utils/hono_jwt.ts').getClaimsFromJWT
let userStatus = 200
let jwksStatus = 200
async function respond(input: string) {
  if (input.endsWith('.well-known/jwks.json'))
    return new Response(JSON.stringify({ keys: [publicJwk] }), { status: jwksStatus })
  return new Response(JSON.stringify({ id: 'user-1' }), { status: userStatus })
}
// The binding's fetch. A global fetch call would mean a URL path to GoTrue.
const fetchMock = vi.fn(respond)
const globalFetch = vi.fn(respond)

async function es256Pair(kid: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return {
    privateJwk: { ...await crypto.subtle.exportKey('jwk', pair.privateKey), alg: 'ES256', kid },
    publicJwk: { ...await crypto.subtle.exportKey('jwk', pair.publicKey), alg: 'ES256', kid },
  }
}

const now = () => Math.floor(Date.now() / 1000)
const claims = (extra: Record<string, unknown> = {}) => ({ sub: 'user-1', role: 'authenticated', exp: now() + 3600, ...extra })
const es256 = (payload: Record<string, unknown>, key: Jwk = privateJwk) => sign(payload, key as never)
const hs256 = (payload: Record<string, unknown>) => sign(payload, 'local-hs256-secret', 'HS256')
const context = (env: Record<string, unknown> = { GOTRUE: { fetch: fetchMock } }) => ({ env }) as unknown as Context
const urls = (mock = fetchMock) => mock.mock.calls.map(call => String(call[0]))
const headersOf = (index: number) => new Headers((fetchMock.mock.calls[index] as unknown as [string, RequestInit])[1].headers)

beforeAll(async () => {
  ({ privateJwk, publicJwk } = await es256Pair(KID))
  otherPrivateJwk = (await es256Pair(KID)).privateJwk
})

beforeEach(async () => {
  // Fresh module per test: empties the JWKS and verified-claims caches.
  vi.resetModules()
  ;({ getClaimsFromJWT } = await import('../backend/functions/_backend/utils/hono_jwt.ts'))
  vi.stubGlobal('fetch', globalFetch)
  fetchMock.mockClear()
  globalFetch.mockClear()
  sessionResets.run.mockReset().mockResolvedValue(null)
  sessionResets.closeClient.mockClear()
  userStatus = 200
  jwksStatus = 200
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('getClaimsFromJWT ES256 (local verification)', () => {
  it('verifies a valid token against the JWKS and reuses the keys', async () => {
    await expect(getClaimsFromJWT(context(), `Bearer ${await es256(claims())}`)).resolves.toMatchObject({ sub: 'user-1' })
    await expect(getClaimsFromJWT(context(), await es256(claims({ sub: 'user-2' })))).resolves.toMatchObject({ sub: 'user-2' })

    expect(urls()).toEqual([JWKS_URL])
    expect(headersOf(0).get('apikey')).toBe('anon-key-value')
    expect(headersOf(0).get('authorization')).toBe('Bearer anon-key-value')
  })

  it('checks admission before a key fetch but skips it for a cached signing key', async () => {
    const deny = vi.fn().mockResolvedValue(false)
    const token = await es256(claims())
    await expect(getClaimsFromJWT(context(), token, deny)).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    await getClaimsFromJWT(context(), token)
    await expect(getClaimsFromJWT(context(), await es256(claims({ sub: 'local' })), deny)).resolves.toMatchObject({ sub: 'local' })
    expect(deny).toHaveBeenCalledTimes(1)
    expect(urls()).toEqual([JWKS_URL])
  })

  it('rejects expired tokens, tokens without exp and bad signatures', async () => {
    await expect(getClaimsFromJWT(context(), await es256(claims({ exp: now() - 1 })))).resolves.toBeNull()
    await expect(getClaimsFromJWT(context(), await es256({ sub: 'user-1' }))).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(getClaimsFromJWT(context(), await es256(claims(), otherPrivateJwk))).resolves.toBeNull()
    expect(urls()).toEqual([JWKS_URL])
  })

  it('accepts an iat slightly in the future, like supabase-js', async () => {
    await expect(getClaimsFromJWT(context(), await es256(claims({ iat: now() + 5 })))).resolves.toMatchObject({ sub: 'user-1' })
  })

  it('rejects an algorithm supabase-js cannot verify', async () => {
    const part = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
    const token = `${part({ alg: 'PS256', typ: 'JWT', kid: KID })}.${part(claims())}.c2ln`
    await expect(getClaimsFromJWT(context(), token)).resolves.toBeNull()
    expect(urls()).toEqual([JWKS_URL])
  })

  it('refetches the JWKS for an unknown kid, then falls back to /user', async () => {
    await getClaimsFromJWT(context(), await es256(claims()))
    const unknown = await es256(claims(), { ...privateJwk, kid: 'rotated-kid' })
    await expect(getClaimsFromJWT(context(), unknown)).resolves.toMatchObject({ sub: 'user-1' })

    expect(urls()).toEqual([JWKS_URL, JWKS_URL, USER_URL])
    expect(headersOf(2).get('authorization')).toBe(`Bearer ${unknown}`)
    expect(headersOf(2).get('apikey')).toBe('anon-key-value')
  })

  it('refetches the JWKS after 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    await getClaimsFromJWT(context(), await es256(claims({ exp: now() + 7200 })))
    vi.setSystemTime(new Date('2026-01-01T00:10:01Z'))
    await getClaimsFromJWT(context(), await es256(claims({ sub: 'user-2', exp: now() + 3600 })))
    expect(urls()).toEqual([JWKS_URL, JWKS_URL])
  })

  it('rejects the token when the JWKS fetch fails, without calling /user', async () => {
    jwksStatus = 500
    await expect(getClaimsFromJWT(context(), await es256(claims()))).resolves.toBeNull()
    expect(urls()).toEqual([JWKS_URL])
  })
})

describe('getClaimsFromJWT /user fallback', () => {
  it('verifies HS256 tokens through GoTrue /user', async () => {
    const token = await hs256(claims())
    await expect(getClaimsFromJWT(context(), token)).resolves.toMatchObject({ sub: 'user-1', role: 'authenticated' })
    expect(urls()).toEqual([USER_URL])
    expect(headersOf(0).get('authorization')).toBe(`Bearer ${token}`)
    expect(headersOf(0).get('x-supabase-api-version')).toBe('2024-01-01')
  })

  it('returns null when /user rejects the token', async () => {
    userStatus = 401
    await expect(getClaimsFromJWT(context(), await hs256(claims()))).resolves.toBeNull()
  })

  it('rejects every token without the GOTRUE binding, the local stack included', async () => {
    await expect(getClaimsFromJWT(context({}), await es256(claims()))).resolves.toBeNull()
    await expect(getClaimsFromJWT(context({}), await hs256(claims()))).resolves.toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('getClaimsFromJWT cache', () => {
  it('reuses a successful verification and does not cache a failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const token = await hs256(claims())
    userStatus = 401
    await expect(getClaimsFromJWT(context(), token)).resolves.toBeNull()

    userStatus = 200
    const first = await getClaimsFromJWT(context(), token)
    const second = await getClaimsFromJWT(context(), token)
    expect(first).toMatchObject({ sub: 'user-1' })
    expect(second).toEqual(first)
    expect(second).not.toBe(first)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    vi.setSystemTime(new Date('2026-01-01T00:00:31Z'))
    await getClaimsFromJWT(context(), token)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('drops a cached result at the token exp', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const token = await hs256(claims({ exp: now() + 10 }))
    await getClaimsFromJWT(context(), token)
    vi.setSystemTime(new Date('2026-01-01T00:00:11Z'))
    await expect(getClaimsFromJWT(context(), token)).resolves.toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('getClaimsFromJWT session reset', () => {
  it('refuses tokens issued up to the reset and accepts later ones', async () => {
    const resetAt = now() - 60
    sessionResets.run.mockResolvedValue({ valid_after: resetAt })

    await expect(getClaimsFromJWT(context(), await es256(claims({ iat: resetAt - 10 })))).resolves.toBeNull()
    await expect(getClaimsFromJWT(context(), await es256(claims({ iat: resetAt })))).resolves.toBeNull()
    await expect(getClaimsFromJWT(context(), await es256(claims()))).resolves.toBeNull()
    await expect(getClaimsFromJWT(context(), await es256(claims({ iat: resetAt + 1 })))).resolves.toMatchObject({ sub: 'user-1' })
    expect(sessionResets.run).toHaveBeenLastCalledWith({}, { userId: 'user-1' })
    expect(sessionResets.closeClient).toHaveBeenCalledTimes(4)
  })

  it('accepts tokens of a user without a reset', async () => {
    sessionResets.run.mockResolvedValue({ valid_after: null })
    await expect(getClaimsFromJWT(context(), await es256(claims({ iat: now() - 6 * 86400 })))).resolves.toMatchObject({ sub: 'user-1' })
  })

  it('reads the reset once per cache window, so a reset applies within 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const token = await es256(claims({ iat: now() - 5 }))
    await getClaimsFromJWT(context(), token)
    await getClaimsFromJWT(context(), token)
    expect(sessionResets.run).toHaveBeenCalledTimes(1)

    sessionResets.run.mockResolvedValue({ valid_after: now() })
    vi.setSystemTime(new Date('2026-01-01T00:00:31Z'))
    await expect(getClaimsFromJWT(context(), token)).resolves.toBeNull()
  })

  it('answers a retryable 503 when the reset cannot be read', async () => {
    sessionResets.run.mockRejectedValue(new Error('Connection terminated unexpectedly'))
    await expect(getClaimsFromJWT(context(), await es256(claims({ iat: now() })))).rejects.toMatchObject({ status: 503 })
    expect(sessionResets.run).toHaveBeenCalledTimes(2)
  })
})
