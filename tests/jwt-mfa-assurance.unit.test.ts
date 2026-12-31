import type { AuthInfo } from '../backend/functions/_backend/utils/hono.ts'
import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const USER_ID = '00000000-0000-4000-8000-000000000101'
const SESSION_ID = '11111111-2222-3333-4444-555555555555'

const { closeClientMock, getPgClientMock, queryMock } = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  getPgClientMock: vi.fn(),
  queryMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
}))

const { assertJwtMfaAssurance, getJwtAal } = await import('../backend/functions/_backend/utils/jwt_mfa_assurance.ts')

function createContext() {
  return {
    get: vi.fn(),
  }
}

function createJwtAuth(claims: Record<string, unknown> = {}): AuthInfo {
  return {
    userId: USER_ID,
    authType: 'jwt',
    jwt: 'jwt-token',
    apikey: null,
    claims: {
      sub: USER_ID,
      ...claims,
    },
  }
}

const FIXED_NOW_MS = Date.parse('2026-12-30T12:00:00.000Z')
const FUTURE_EXPIRES_AT = new Date(FIXED_NOW_MS + 60_000).toISOString()
const PAST_EXPIRES_AT = new Date(FIXED_NOW_MS - 1).toISOString()
const BOUNDARY_EXPIRES_AT = new Date(FIXED_NOW_MS).toISOString()

function mockPgResponses(hasVerifiedMfa: boolean, impersonationExpiresAt?: string | null) {
  queryMock.mockReset()
  queryMock.mockResolvedValueOnce({ rows: [{ has_verified_mfa: hasVerifiedMfa }] })
  if (impersonationExpiresAt !== undefined) {
    queryMock.mockResolvedValueOnce({
      rows: impersonationExpiresAt === null ? [] : [{ expires_at: impersonationExpiresAt }],
    })
  }
  getPgClientMock.mockReturnValue(mockPgClient(queryMock))
}

describe('getJwtAal', () => {
  it('defaults missing claims to aal1', () => {
    expect(getJwtAal(undefined)).toBe('aal1')
    expect(getJwtAal({ sub: USER_ID })).toBe('aal1')
  })

  it('returns explicit aal claims', () => {
    expect(getJwtAal({ sub: USER_ID, aal: 'aal2' })).toBe('aal2')
  })
})

describe('assertJwtMfaAssurance', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('allows API-key auth without checking MFA', async () => {
    await expect(assertJwtMfaAssurance(createContext() as never, {
      userId: USER_ID,
      authType: 'apikey',
      jwt: null,
      apikey: null,
    })).resolves.toBeUndefined()
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it('allows JWT users without verified MFA factors at aal1', async () => {
    mockPgResponses(false)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({ aal: 'aal1' }))).resolves.toBeUndefined()
    expect(queryMock).toHaveBeenCalledTimes(1)
  })

  it('allows JWT users without verified MFA factors at aal2', async () => {
    mockPgResponses(false)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({ aal: 'aal2' }))).resolves.toBeUndefined()
    expect(queryMock).toHaveBeenCalledTimes(1)
  })

  it('rejects JWT users without verified MFA factors when aal is unknown', async () => {
    mockPgResponses(false)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({ aal: 'aal3' }))).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HTTPException)
      expect((error as HTTPException).status).toBe(403)
      expect((error as HTTPException).cause).toMatchObject({ error: 'mfa_required' })
      return true
    })
    expect(queryMock).toHaveBeenCalledTimes(1)
  })

  it('rejects MFA-enrolled JWT users at aal1', async () => {
    mockPgResponses(true)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({ aal: 'aal1' }))).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HTTPException)
      expect((error as HTTPException).status).toBe(403)
      expect((error as HTTPException).cause).toMatchObject({ error: 'mfa_required' })
      return true
    })
    expect(queryMock).toHaveBeenCalledTimes(1)
  })

  it('allows MFA-enrolled JWT users at aal2', async () => {
    mockPgResponses(true)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({ aal: 'aal2' }))).resolves.toBeUndefined()
    expect(queryMock).toHaveBeenCalledTimes(1)
  })

  it('allows active platform-admin impersonation sessions at aal1', async () => {
    mockPgResponses(true, FUTURE_EXPIRES_AT)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({
      aal: 'aal1',
      session_id: SESSION_ID,
    }))).resolves.toBeUndefined()
    expect(queryMock).toHaveBeenCalledTimes(2)
    expect(queryMock.mock.calls[1]?.[0]).not.toMatch(/\bnow\s*\(|\bcurrent_timestamp\b/i)
  })

  it('rejects expired platform-admin impersonation sessions at aal1', async () => {
    mockPgResponses(true, PAST_EXPIRES_AT)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({
      aal: 'aal1',
      session_id: SESSION_ID,
    }))).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HTTPException)
      expect((error as HTTPException).status).toBe(403)
      return true
    })
    expect(queryMock).toHaveBeenCalledTimes(2)
  })

  it('rejects platform-admin impersonation sessions at exact expiry boundary (expires_at === now)', async () => {
    mockPgResponses(true, BOUNDARY_EXPIRES_AT)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({
      aal: 'aal1',
      session_id: SESSION_ID,
    }))).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HTTPException)
      expect((error as HTTPException).status).toBe(403)
      return true
    })
    expect(queryMock).toHaveBeenCalledTimes(2)
  })

  it('rejects impersonation lookup when session_id is malformed', async () => {
    mockPgResponses(true)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({
      aal: 'aal1',
      session_id: 'not-a-uuid',
    }))).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HTTPException)
      expect((error as HTTPException).status).toBe(403)
      return true
    })
    expect(queryMock).toHaveBeenCalledTimes(1)
  })

  it('rejects impersonation lookup when session_id belongs to another user', async () => {
    mockPgResponses(true, null)
    await expect(assertJwtMfaAssurance(createContext() as never, createJwtAuth({
      aal: 'aal1',
      session_id: '99999999-9999-4999-8999-999999999999',
    }))).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(HTTPException)
      expect((error as HTTPException).status).toBe(403)
      return true
    })
    expect(queryMock).toHaveBeenCalledTimes(2)
  })
})
