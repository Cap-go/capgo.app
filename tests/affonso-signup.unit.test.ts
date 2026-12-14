import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mockedEnv: Record<string, string> = {}
const userRow = vi.fn()
const getPgClientMock = vi.fn()
const USER_ID = '00000000-0000-4000-8000-000000000001'

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    env: () => mockedEnv,
  }
})

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: getPgClientMock,
  closeClient: vi.fn(),
}))

const NOW = Date.parse('2026-11-28T12:00:00Z')
const fetchMock = vi.fn()
const cloudlogErr = vi.fn()
const cloudlog = vi.fn()

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog,
  cloudlogErr,
}))

function createContext(userId?: string) {
  return {
    get: (key: string) => {
      if (key === 'requestId')
        return 'request-id'
      if (key === 'auth')
        return userId ? { userId } : undefined
      return undefined
    },
    req: { header: () => undefined },
  } as any
}

beforeEach(() => {
  for (const key of Object.keys(mockedEnv))
    delete mockedEnv[key]
  Object.assign(mockedEnv, { AFFONSO_API_KEY: 'sk_live_affonso', CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true' })
  userRow.mockReset()
  userRow.mockReturnValue({ email: 'buyer@example.com', first_name: 'Ada', last_name: 'Lovelace', created_at: '2026-11-20T10:00:00Z' })
  getPgClientMock.mockReset()
  getPgClientMock.mockResolvedValue(mockPgClient(async () => {
    const row = userRow()
    return { rows: row ? [row] : [] }
  }))
  fetchMock.mockReset()
  cloudlog.mockReset()
  cloudlogErr.mockReset()
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true, data: { id: 'clk_1', status: 'lead' } }), { status: 201 }))
  vi.stubGlobal('fetch', fetchMock)
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('trackAffonsoSignup', () => {
  it('sends the signup with the user email, name and id', async () => {
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID, { requireRecentAccount: true, now: NOW })).resolves.toBe('tracked')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.affonso.io/v1/signups')
    expect(init.headers.Authorization).toBe('Bearer sk_live_affonso')
    expect(JSON.parse(init.body)).toEqual({
      click_id: 'clk_1',
      email: 'buyer@example.com',
      external_user_id: USER_ID,
      name: 'Ada Lovelace',
    })
  })

  it('omits an empty name', async () => {
    userRow.mockReturnValue({ email: 'buyer@example.com', first_name: '', last_name: null, created_at: null })
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await trackAffonsoSignup(createContext(), 'clk_1', USER_ID)

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('name')
  })

  it('skips accounts older than the affiliate cookie when a recent account is required', async () => {
    userRow.mockReturnValue({ email: 'old@example.com', first_name: 'Old', last_name: 'User', created_at: '2026-09-01T00:00:00Z' })
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID, { requireRecentAccount: true, now: NOW })).resolves.toBe('account_too_old')
    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID, { now: NOW })).resolves.toBe('tracked')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects malformed click ids and missing configuration without calling Affonso', async () => {
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk 1;<script>', USER_ID)).resolves.toBe('invalid_click')
    await expect(trackAffonsoSignup(createContext(), 42, USER_ID)).resolves.toBe('invalid_click')
    delete mockedEnv.AFFONSO_API_KEY
    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID)).resolves.toBe('no_api_key')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('treats CLICK_NOT_FOUND as an invalid click without logging an error', async () => {
    fetchMock.mockResolvedValue(new Response('{"success":false,"error":{"code":"CLICK_NOT_FOUND","message":"Click not found or does not belong to your team"}}', { status: 404 }))
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID)).resolves.toBe('invalid_click')
    expect(cloudlogErr).not.toHaveBeenCalled()
    expect(cloudlog).toHaveBeenCalledWith(expect.objectContaining({ message: 'Affonso signup skipped unknown click' }))
  })

  it('still surfaces server failures', async () => {
    fetchMock.mockResolvedValue(new Response('internal error', { status: 500 }))
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID)).rejects.toThrow('responded 500')
  })

  it('still errors on an unrecognized Affonso 404', async () => {
    fetchMock.mockResolvedValue(new Response('<html>not found</html>', { status: 404 }))
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk_1', USER_ID)).rejects.toThrow('responded 404')
    expect(cloudlogErr).not.toHaveBeenCalled()
  })

  it('still errors on an unrecognized Affonso 404', async () => {
    fetchMock.mockResolvedValue(new Response('<html>not found</html>', { status: 404 }))
    const { trackAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    await expect(trackAffonsoSignup(createContext(), 'clk_1', 'user-1')).rejects.toThrow('responded 404')
    expect(cloudlogErr).not.toHaveBeenCalled()
  })
})

describe('scheduleAffonsoSignup', () => {
  it('records the signup for the authenticated user and never throws', async () => {
    fetchMock.mockRejectedValue(new Error('network down'))
    const { scheduleAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    expect(() => scheduleAffonsoSignup(createContext(USER_ID), 'clk_1')).not.toThrow()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(cloudlogErr).toHaveBeenCalledTimes(1))
  })

  it('does not log an error when Affonso rejects a stale click', async () => {
    fetchMock.mockResolvedValue(new Response('{"success":false,"error":{"code":"CLICK_NOT_FOUND"}}', { status: 404 }))
    const { scheduleAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    scheduleAffonsoSignup(createContext(USER_ID), 'clk_1')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(cloudlog).toHaveBeenCalled())
    expect(cloudlogErr).not.toHaveBeenCalled()
  })

  it('does nothing without a user or click id', async () => {
    const { scheduleAffonsoSignup } = await import('../supabase/functions/_backend/utils/affonso.ts')

    scheduleAffonsoSignup(createContext(), 'clk_1')
    scheduleAffonsoSignup(createContext(USER_ID), undefined)
    scheduleAffonsoSignup(createContext(USER_ID), '')
    await Promise.resolve()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(userRow).not.toHaveBeenCalled()
  })
})
