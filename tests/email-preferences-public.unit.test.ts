import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  buildRequestMock,
  getEnvMock,
  matchJsonMock,
  putJsonMock,
  syncUserPreferenceTagsMock,
  unsubscribeBentoMock,
  getBentoSubscriberEmailByUuidMock,
  usersMaybeSingleMock,
  usersUpdateEqMock,
  usersUpdateMaybeSingleMock,
  verifyCaptchaTokenMock,
} = vi.hoisted(() => {
  interface UsersRow {
    id: string
    email: string
    enable_notifications: boolean
    opt_for_newsletters: boolean
    email_preferences: Record<string, boolean>
  }
  interface UsersQueryResult {
    data: UsersRow | null
    error: { message: string } | null
  }

  return {
    buildRequestMock: vi.fn((_path: string, _keyParams: Record<string, string>) => new Request('https://cache.local/email-preferences')),
    getEnvMock: vi.fn((_c: unknown, key: string) => {
      if (key === 'CAPTCHA_SECRET_KEY')
        return ''
      return ''
    }),
    matchJsonMock: vi.fn(async (_req: Request): Promise<unknown> => null),
    putJsonMock: vi.fn(async (_req: Request, _payload: unknown, _ttlSeconds?: number) => undefined),
    syncUserPreferenceTagsMock: vi.fn(async () => undefined),
    unsubscribeBentoMock: vi.fn(async () => true),
    getBentoSubscriberEmailByUuidMock: vi.fn(async (): Promise<string | null | undefined> => null),
    usersMaybeSingleMock: vi.fn(async (): Promise<UsersQueryResult> => ({ data: null, error: null })),
    usersUpdateEqMock: vi.fn(),
    usersUpdateMaybeSingleMock: vi.fn(async (): Promise<UsersQueryResult> => ({ data: null, error: null })),
    verifyCaptchaTokenMock: vi.fn(async () => undefined),
  }
})

vi.mock('../backend/functions/_backend/utils/bento.ts', () => ({
  unsubscribeBento: unsubscribeBentoMock,
  getBentoSubscriberEmailByUuid: getBentoSubscriberEmailByUuidMock,
}))

vi.mock('../backend/functions/_backend/utils/cache.ts', () => ({
  CacheHelper: class {
    buildRequest(path: string, params: Record<string, string> = {}) {
      buildRequestMock(path, params)
      const search = new URLSearchParams(params).toString()
      return new Request(`https://cache.local${path}${search ? `?${search}` : ''}`)
    }
    matchJson = matchJsonMock
    putJson = putJsonMock
  },
}))

vi.mock('../backend/functions/_backend/utils/captcha.ts', () => ({
  verifyCaptchaToken: verifyCaptchaTokenMock,
}))

vi.mock('../backend/functions/_backend/utils/rate_limit.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/rate_limit.ts')>()
  return {
    ...actual,
    getClientIP: () => '203.0.113.10',
  }
})

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: () => undefined,
  getPgClient: async () => mockPgClient(async (text: string, values: readonly unknown[] = []) => {
    const run = async (result: Promise<{ data: unknown, error: unknown }>) => {
      const { data, error } = await result
      if (error)
        throw error
      return { rows: data ? [data as Record<string, unknown>] : [] }
    }
    // The lookup now narrows the shared `usersRef` base, whose rows decode positionally by column.
    if (/FROM public\.users\s+\) reylo_query where \(reylo_query\."email" ILIKE \$1\)/s.test(text)) {
      const { data, error } = await usersMaybeSingleMock()
      if (error)
        throw error
      const user = data as Record<string, unknown> | null
      return {
        rows: user
          ? [{
              id: user.id,
              email: user.email,
              first_name: null,
              last_name: null,
              image_url: null,
              country: null,
              created_at: '2026-01-01T00:00:00.000Z',
              updated_at: '2026-01-01T00:00:00.000Z',
              enable_notifications: user.enable_notifications,
              opt_for_newsletters: user.opt_for_newsletters,
              email_preferences: user.email_preferences,
              ban_time: null,
              created_via_invite: false,
              format_locale: null,
              discord_username: null,
              github_username: null,
              github_id: null,
            }]
          : [],
      }
    }
    if (/^UPDATE public\.users/s.test(text)) {
      usersUpdateEqMock({
        email_preferences: typeof values[0] === 'string' ? JSON.parse(values[0]) : values[0],
        enable_notifications: values[1],
        opt_for_newsletters: values[2],
      })
      return run(usersUpdateMaybeSingleMock())
    }
    throw new Error(`unexpected query ${text}`)
  }),
}))

vi.mock('../backend/functions/_backend/utils/user_preferences.ts', () => ({
  syncUserPreferenceTags: syncUserPreferenceTagsMock,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    getEnv: getEnvMock,
  }
})

const {
  app,
  PUBLIC_EMAIL_PREFERENCE_KEYS,
  escapeIlikeExact,
  sanitizeOptOutPreferences,
  visitorUuidSchema,
} = await import('../backend/functions/_backend/private/email_preferences.ts')

const VISITOR_UUID = '11111111-1111-4111-8111-111111111111'
const VISITOR_UUID_BENTO = '11111111111141118111111111111111'

async function postPreferences(body: unknown) {
  return await app.request('http://local/', {
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  })
}

async function getPreferences(query: string) {
  return await app.request(`http://local/${query}`, {
    method: 'GET',
  })
}

describe('public email preferences endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getEnvMock.mockImplementation((_c: unknown, key: string) => {
      if (key === 'CAPTCHA_SECRET_KEY')
        return ''
      return ''
    })
    matchJsonMock.mockResolvedValue(null)
    usersMaybeSingleMock.mockResolvedValue({ data: null, error: null })
    usersUpdateMaybeSingleMock.mockResolvedValue({ data: null, error: null })
    unsubscribeBentoMock.mockResolvedValue(true)
    getBentoSubscriberEmailByUuidMock.mockResolvedValue(null)
    verifyCaptchaTokenMock.mockResolvedValue(undefined)
  })

  it('escapes ilike wildcards in emails', () => {
    expect(escapeIlikeExact('a%b_c\\d@example.com')).toBe('a\\%b\\_c\\\\d@example.com')
  })

  it('strips unknown keys and ignores re-enable attempts', () => {
    expect(sanitizeOptOutPreferences({
      onboarding: false,
      weekly_stats: true,
      admin: false,
    })).toEqual({ onboarding: false })
  })

  it('accepts security_updates opt-out from the public allowlist', () => {
    expect(PUBLIC_EMAIL_PREFERENCE_KEYS).toContain('security_updates')
    expect(sanitizeOptOutPreferences({ security_updates: false })).toEqual({ security_updates: false })
  })

  it('returns ok for unknown emails without creating a user', async () => {
    const response = await postPreferences({
      email: 'nobody@example.com',
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(usersUpdateEqMock).not.toHaveBeenCalled()
    expect(unsubscribeBentoMock).not.toHaveBeenCalled()
    expect(syncUserPreferenceTagsMock).not.toHaveBeenCalled()
    expect(verifyCaptchaTokenMock).not.toHaveBeenCalled()
  })

  it('returns ok for unknown emails when unsubscribe_all and still unsubscribes Bento', async () => {
    const response = await postPreferences({
      email: 'nobody@example.com',
      unsubscribe_all: true,
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(unsubscribeBentoMock).toHaveBeenCalledWith(expect.anything(), 'nobody@example.com')
    expect(usersUpdateEqMock).not.toHaveBeenCalled()
  })

  it('applies opt-outs without re-enabling existing prefs', async () => {
    const user = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'user@example.com',
      enable_notifications: true,
      opt_for_newsletters: true,
      email_preferences: { onboarding: false, weekly_stats: true },
    }
    usersMaybeSingleMock.mockResolvedValue({ data: user, error: null })
    usersUpdateMaybeSingleMock.mockResolvedValue({
      data: {
        ...user,
        email_preferences: { onboarding: false, weekly_stats: false },
      },
      error: null,
    })

    const response = await postPreferences({
      email: 'User@Example.com',
      preferences: {
        onboarding: true,
        weekly_stats: false,
        admin: true,
      },
      enable_notifications: true,
      opt_for_newsletters: true,
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(usersUpdateEqMock).toHaveBeenCalledWith({
      email_preferences: { onboarding: false, weekly_stats: false },
      enable_notifications: true,
      opt_for_newsletters: true,
    })
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledOnce()
    expect(unsubscribeBentoMock).not.toHaveBeenCalled()
  })

  it('disables general flags only when explicitly opted out', async () => {
    const user = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'user@example.com',
      enable_notifications: true,
      opt_for_newsletters: true,
      email_preferences: {},
    }
    usersMaybeSingleMock.mockResolvedValue({ data: user, error: null })
    usersUpdateMaybeSingleMock.mockResolvedValue({
      data: { ...user, enable_notifications: false, opt_for_newsletters: true },
      error: null,
    })

    const response = await postPreferences({
      email: 'user@example.com',
      enable_notifications: false,
    })

    expect(response.status).toBe(200)
    expect(usersUpdateEqMock).toHaveBeenCalledWith(expect.objectContaining({
      enable_notifications: false,
      opt_for_newsletters: true,
    }))
  })

  it('disables all prefs and unsubscribes Bento when unsubscribe_all is set', async () => {
    const user = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'user@example.com',
      enable_notifications: true,
      opt_for_newsletters: true,
      email_preferences: { onboarding: true },
    }
    usersMaybeSingleMock.mockResolvedValue({ data: user, error: null })
    usersUpdateMaybeSingleMock.mockResolvedValue({
      data: {
        ...user,
        enable_notifications: false,
        opt_for_newsletters: false,
        email_preferences: Object.fromEntries(PUBLIC_EMAIL_PREFERENCE_KEYS.map(key => [key, false])),
      },
      error: null,
    })

    const response = await postPreferences({
      email: 'user@example.com',
      unsubscribe_all: true,
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(unsubscribeBentoMock).toHaveBeenCalledWith(expect.anything(), 'user@example.com')
    expect(syncUserPreferenceTagsMock).toHaveBeenCalledOnce()
  })

  it('still unsubscribes Bento when capgo lookup misses and unsubscribe_all is set', async () => {
    usersMaybeSingleMock.mockResolvedValue({ data: null, error: null })

    const response = await postPreferences({
      email: 'user@example.com',
      unsubscribe_all: true,
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(unsubscribeBentoMock).toHaveBeenCalledWith(expect.anything(), 'user@example.com')
  })

  it('returns unavailable when capgo lookup fails without unsubscribe', async () => {
    usersMaybeSingleMock.mockResolvedValue({ data: null, error: { message: 'db down' } })

    const response = await postPreferences({
      email: 'user@example.com',
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'email_preferences_unavailable' })
  })

  it('rejects invalid payloads without revealing account state', async () => {
    const response = await postPreferences({ email: 'not-an-email' })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_payload' })
    expect(usersMaybeSingleMock).not.toHaveBeenCalled()
  })

  it('requires captcha when CAPTCHA_SECRET_KEY is set', async () => {
    getEnvMock.mockImplementation((_c: unknown, key: string) => {
      if (key === 'CAPTCHA_SECRET_KEY')
        return 'test-secret'
      return ''
    })

    const response = await postPreferences({
      email: 'nobody@example.com',
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_captcha' })
    expect(verifyCaptchaTokenMock).not.toHaveBeenCalled()
    expect(usersMaybeSingleMock).not.toHaveBeenCalled()
  })

  it('verifies captcha token when CAPTCHA_SECRET_KEY is set', async () => {
    getEnvMock.mockImplementation((_c: unknown, key: string) => {
      if (key === 'CAPTCHA_SECRET_KEY')
        return 'test-secret'
      return ''
    })
    const user = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'user@example.com',
      enable_notifications: true,
      opt_for_newsletters: true,
      email_preferences: { onboarding: true },
    }
    usersMaybeSingleMock.mockResolvedValue({ data: user, error: null })
    usersUpdateMaybeSingleMock.mockResolvedValue({
      data: { ...user, email_preferences: { onboarding: false } },
      error: null,
    })

    const response = await postPreferences({
      email: 'user@example.com',
      preferences: { onboarding: false },
      captcha_token: 'turnstile-token',
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(verifyCaptchaTokenMock).toHaveBeenCalledWith(expect.anything(), 'turnstile-token', 'test-secret')
  })

  it('accepts dashed and 32-hex Bento visitor ids while preserving format', () => {
    expect(visitorUuidSchema.safeParse(VISITOR_UUID).success).toBe(true)
    expect(visitorUuidSchema.safeParse(VISITOR_UUID_BENTO).success).toBe(true)
    expect(visitorUuidSchema.safeParse('not-a-uuid').success).toBe(false)
    expect(visitorUuidSchema.parse(VISITOR_UUID.toUpperCase())).toBe(VISITOR_UUID)
    expect(visitorUuidSchema.parse(VISITOR_UUID_BENTO.toUpperCase())).toBe(VISITOR_UUID_BENTO)
  })

  it('rejects posts that include neither email nor uuid', async () => {
    const response = await postPreferences({
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_payload' })
    expect(usersMaybeSingleMock).not.toHaveBeenCalled()
    expect(getBentoSubscriberEmailByUuidMock).not.toHaveBeenCalled()
  })

  it.each([VISITOR_UUID, VISITOR_UUID_BENTO])('resolves uuid %s posts through Bento then applies opt-outs', async (uuid) => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('user@example.com')
    const user = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'user@example.com',
      enable_notifications: true,
      opt_for_newsletters: true,
      email_preferences: { onboarding: true },
    }
    usersMaybeSingleMock.mockResolvedValue({ data: user, error: null })
    usersUpdateMaybeSingleMock.mockResolvedValue({
      data: {
        ...user,
        email_preferences: { onboarding: false },
      },
      error: null,
    })

    const response = await postPreferences({
      uuid,
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(getBentoSubscriberEmailByUuidMock).toHaveBeenCalledWith(expect.anything(), uuid)
    expect(usersUpdateEqMock).toHaveBeenCalledWith(expect.objectContaining({
      email_preferences: { onboarding: false },
    }))
  })

  it('unsubscribes Bento with the resolved uuid email', async () => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('user@example.com')

    const response = await postPreferences({
      uuid: VISITOR_UUID,
      unsubscribe_all: true,
    })

    expect(response.status).toBe(200)
    expect(unsubscribeBentoMock).toHaveBeenCalledWith(expect.anything(), 'user@example.com')
  })

  it('returns not found for unknown uuids without creating a user', async () => {
    const response = await postPreferences({
      uuid: VISITOR_UUID,
      unsubscribe_all: true,
    })

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: 'email_preferences_not_found' })
    expect(getBentoSubscriberEmailByUuidMock).toHaveBeenCalledWith(expect.anything(), VISITOR_UUID)
    expect(usersUpdateEqMock).not.toHaveBeenCalled()
    expect(unsubscribeBentoMock).not.toHaveBeenCalled()
  })

  it('prefers an explicit email over uuid lookup', async () => {
    const response = await postPreferences({
      email: 'nobody@example.com',
      uuid: VISITOR_UUID,
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(200)
    expect(getBentoSubscriberEmailByUuidMock).not.toHaveBeenCalled()
    expect(usersMaybeSingleMock).toHaveBeenCalled()
  })

  it.each([
    [`?uuid=${VISITOR_UUID}`, VISITOR_UUID],
    [`?uuid=${VISITOR_UUID}&bento_uuid=22222222-2222-4222-8222-222222222222`, VISITOR_UUID],
    [`?bento_uuid=${VISITOR_UUID}`, VISITOR_UUID],
    [`?email=${VISITOR_UUID}`, VISITOR_UUID],
    [`?email=${VISITOR_UUID}&bento_uuid=${VISITOR_UUID}`, VISITOR_UUID],
    [`?uuid=${VISITOR_UUID_BENTO}`, VISITOR_UUID_BENTO],
    [`?email=${VISITOR_UUID_BENTO}`, VISITOR_UUID_BENTO],
  ])('resolves GET %s so the public page can prefill without email in the URL', async (query, expectedUuid) => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('user@example.com')

    const response = await getPreferences(query)

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok', email: 'user@example.com' })
    expect(getBentoSubscriberEmailByUuidMock).toHaveBeenCalledWith(expect.anything(), expectedUuid)
  })

  it('shares the same rate-limit key for dashed and 32-hex forms of the same visitor id', async () => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('user@example.com')

    await getPreferences(`?uuid=${VISITOR_UUID}`)
    const dashedKey = buildRequestMock.mock.calls.find(([path]) => path === '/rate-limit/email-preferences-lookup-email')?.[1]?.email

    buildRequestMock.mockClear()
    await getPreferences(`?uuid=${VISITOR_UUID_BENTO}`)
    const hexKey = buildRequestMock.mock.calls.find(([path]) => path === '/rate-limit/email-preferences-lookup-email')?.[1]?.email

    expect(dashedKey).toBeTruthy()
    expect(dashedKey).toBe(hexKey)
  })

  it('returns not found on GET when the uuid is unknown', async () => {
    const response = await getPreferences(`?uuid=${VISITOR_UUID}`)

    expect(response.status).toBe(404)
    await expect(response.json()).resolves.toMatchObject({ error: 'email_preferences_not_found' })
  })

  it.each(['', '?email=user@example.com'])('rejects GET %j without a visitor uuid and never looks up by email', async (query) => {
    const response = await getPreferences(query)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_payload' })
    expect(getBentoSubscriberEmailByUuidMock).not.toHaveBeenCalled()
  })

  it.each([
    { email: VISITOR_UUID, unsubscribe_all: true },
    { bento_uuid: VISITOR_UUID, unsubscribe_all: true },
    { id: VISITOR_UUID, unsubscribe_all: true },
    { email: VISITOR_UUID, bento_uuid: VISITOR_UUID, unsubscribe_all: true },
    { uuid: VISITOR_UUID, email: '22222222-2222-4222-8222-222222222222', unsubscribe_all: true },
    { uuid: VISITOR_UUID, bento_uuid: '22222222-2222-4222-8222-222222222222', unsubscribe_all: true },
    { uuid: 'not-a-uuid', bento_uuid: VISITOR_UUID, unsubscribe_all: true },
    { email: '  ', bento_uuid: VISITOR_UUID, unsubscribe_all: true },
  ])('accepts POST %o when visitor uuid is sent in email, id, uuid, or bento_uuid fields', async (payload) => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('user@example.com')

    const response = await postPreferences(payload)

    expect(response.status).toBe(200)
    expect(getBentoSubscriberEmailByUuidMock).toHaveBeenCalledWith(expect.anything(), VISITOR_UUID)
    expect(unsubscribeBentoMock).toHaveBeenCalledWith(expect.anything(), 'user@example.com')
  })

  it('rejects POST when email is nonempty and malformed even if uuid is valid', async () => {
    const response = await postPreferences({
      email: 'not-an-email',
      uuid: VISITOR_UUID,
      unsubscribe_all: true,
    })

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_payload' })
    expect(getBentoSubscriberEmailByUuidMock).not.toHaveBeenCalled()
  })

  it('returns a retryable error on GET when Bento lookup fails', async () => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue(undefined)

    const response = await getPreferences(`?uuid=${VISITOR_UUID}`)

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'email_preferences_unavailable' })
  })

  it('returns a retryable error on POST when uuid lookup fails', async () => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue(undefined)

    const response = await postPreferences({
      uuid: VISITOR_UUID,
      unsubscribe_all: true,
    })

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'email_preferences_unavailable' })
    expect(unsubscribeBentoMock).not.toHaveBeenCalled()
    expect(usersUpdateEqMock).not.toHaveBeenCalled()
  })

  it('returns ok for unknown uuid emails when Bento resolves but Capgo has no user', async () => {
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('nobody@example.com')

    const response = await postPreferences({
      uuid: VISITOR_UUID,
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status: 'ok' })
    expect(usersUpdateEqMock).not.toHaveBeenCalled()
  })

  it('uses a fixed 15-minute window and does not rewrite cache entries once over the limit', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const cacheStore = new Map<string, unknown>()
    matchJsonMock.mockImplementation(async (req: Request) => cacheStore.get(req.url) ?? null)
    putJsonMock.mockImplementation(async (req: Request, payload: unknown) => {
      cacheStore.set(req.url, payload)
    })

    try {
      const windowEnd = 1_000_000 + 15 * 60 * 1000
      for (let i = 0; i < 10; i++) {
        vi.setSystemTime(1_000_000 + i * 30_000)
        const res = await postPreferences({
          email: 'limited@example.com',
          preferences: { onboarding: false },
        })
        expect(res.status).toBe(200)
      }

      // 11th request hits the per-email limit (10) and must NOT rewrite the per-email entry.
      const putsBeforeReject = putJsonMock.mock.calls.length
      vi.setSystemTime(1_000_000 + 10 * 60 * 1000)
      const rejected = await postPreferences({
        email: 'limited@example.com',
        preferences: { onboarding: false },
      })
      expect(rejected.status).toBe(429)
      const emailPutsAfterReject = putJsonMock.mock.calls
        .slice(putsBeforeReject)
        .filter(([req]) => req.url.includes('/rate-limit/email-preferences-email'))
      expect(emailPutsAfterReject).toHaveLength(0)

      // Stored per-email counter preserves original resetAt (never extended).
      const emailKey = [...cacheStore.keys()].find(k => k.includes('/rate-limit/email-preferences-email'))!
      expect(cacheStore.get(emailKey)).toEqual({ count: 10, resetAt: windowEnd })

      // After the fixed window expires, requests succeed again.
      vi.setSystemTime(windowEnd + 1)
      const recovered = await postPreferences({
        email: 'limited@example.com',
        preferences: { onboarding: false },
      })
      expect(recovered.status).toBe(200)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('does not bump the per-email rate limit before captcha verification passes', async () => {
    getEnvMock.mockImplementation((_c: unknown, key: string) => (key === 'CAPTCHA_SECRET_KEY' ? 'test-secret' : ''))

    const response = await postPreferences({
      email: 'victim@example.com',
      preferences: { onboarding: false },
    })

    expect(response.status).toBe(400)
    const putUrls = putJsonMock.mock.calls.map(([req]) => req.url)
    expect(putUrls.some(url => url.includes('/rate-limit/email-preferences?'))).toBe(true)
    expect(putUrls.some(url => url.includes('/rate-limit/email-preferences-email'))).toBe(false)
  })

  it('does not let 10 GET /?uuid= lookups block a captcha-verified POST opt-out for that UUID', async () => {
    getEnvMock.mockImplementation((_c: unknown, key: string) => (key === 'CAPTCHA_SECRET_KEY' ? 'test-secret' : ''))
    getBentoSubscriberEmailByUuidMock.mockResolvedValue('victim@example.com')

    const cacheStore = new Map<string, unknown>()
    matchJsonMock.mockImplementation(async (req: Request) => cacheStore.get(req.url) ?? null)
    putJsonMock.mockImplementation(async (req: Request, payload: unknown) => {
      cacheStore.set(req.url, payload)
    })

    for (let i = 0; i < 10; i++) {
      const lookupRes = await getPreferences(`?uuid=${VISITOR_UUID}`)
      expect(lookupRes.status).toBe(200)
    }

    // 11th GET lookup hits the dedicated lookup-UUID limit.
    const blockedLookup = await getPreferences(`?uuid=${VISITOR_UUID}`)
    expect(blockedLookup.status).toBe(429)

    // Captcha-verified POST opt-out for the same UUID uses its own counter and succeeds.
    const postRes = await postPreferences({
      uuid: VISITOR_UUID,
      preferences: { onboarding: false },
      captcha_token: 'turnstile-token',
    })
    expect(postRes.status).toBe(200)
    await expect(postRes.json()).resolves.toEqual({ status: 'ok' })
    expect(verifyCaptchaTokenMock).toHaveBeenCalledWith(expect.anything(), 'turnstile-token', 'test-secret')

    const keys = [...cacheStore.keys()]
    expect(keys.some(url => url.includes('/rate-limit/email-preferences-lookup-email'))).toBe(true)
    expect(keys.some(url => url.includes('/rate-limit/email-preferences-email'))).toBe(true)
  })
})
