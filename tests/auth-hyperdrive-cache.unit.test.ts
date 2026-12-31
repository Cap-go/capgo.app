import { readFileSync } from 'node:fs'
import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onError } from '../backend/functions/_backend/utils/on_error.ts'
import { isApiKeyExpired, isTimestampAfterNow } from '../backend/functions/_backend/utils/pg_auth_lookup.ts'
import {
  checkActivePlatformImpersonation,
  findActiveApikeyById,
  findActiveApikeyByIdRows,
} from '../backend/functions/_backend/utils/queries.generated.ts'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const {
  closeClientMock,
  getPgClientMock,
  getPgExecutorMock,
  queryMock,
  recordFailedAuthMock,
  releasePgClientMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(async () => undefined),
  getPgClientMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
  queryMock: vi.fn(),
  recordFailedAuthMock: vi.fn(async () => undefined),
  releasePgClientMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/logging.ts')>(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  getPgExecutor: getPgExecutorMock,
  logPgError: vi.fn(),
  releasePgClient: releasePgClientMock,
  withPgTransaction: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg_auth_retry.ts', () => ({
  waitAuthPgRetryJitter: vi.fn(async () => undefined),
}))

vi.mock('../backend/functions/_backend/utils/rate_limit.ts', () => ({
  isAPIKeyRateLimited: vi.fn(async () => ({ limited: false })),
  isIPRateLimited: vi.fn(async () => ({ limited: false })),
  recordAPIKeyUsage: vi.fn(async () => ({ count: 1 })),
  recordFailedAuth: recordFailedAuthMock,
  setAPIKeyRateLimitHeaders: vi.fn(),
  setFailedAuthRateLimitPolicyHeader: vi.fn(),
}))

const { checkKey, checkKeyById } = await import('../backend/functions/_backend/utils/supabase.ts')
const { middlewareKey } = await import('../backend/functions/_backend/utils/hono_middleware.ts')

const FIXED_NOW_MS = Date.parse('2026-12-30T12:00:00.000Z')
const USER_ID = '00000000-0000-4000-8000-000000000101'
const PARENT_RBAC_ID = '00000000-0000-4000-8000-000000000201'
const SUBKEY_RBAC_ID = '00000000-0000-4000-8000-000000000202'

const VOLATILE_TIME_SQL_RE = /\b(?:now|clock_timestamp|statement_timestamp|transaction_timestamp)\s*\(|\bcurrent_timestamp\b/i

function makeApiKeyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 42n,
    created_at: '2026-01-01T00:00:00.000Z',
    user_id: USER_ID,
    key: 'capgo_00000000-0000-4000-8000-000000000042',
    key_hash: null,
    updated_at: '2026-01-01T00:00:00.000Z',
    name: 'test-key',
    expires_at: null,
    rbac_id: SUBKEY_RBAC_ID,
    ...overrides,
  }
}

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'req-hyperdrive-auth-test' : undefined,
  } as any
}

function createMiddlewareKeyApp() {
  const app = new Hono()
  app.onError(onError('test-hyperdrive-auth'))
  app.get('/', middlewareKey({ usePostgres: true, readOnly: true }), c => c.json({
    status: 'ok',
    apikeyId: c.get('apikey')?.id,
    subkeyId: c.get('subkey')?.id ?? null,
  }))
  return app
}

describe('auth queries stay Hyperdrive-cacheable (no volatile time functions)', () => {
  const querySpecs = [
    {
      name: 'find_active_apikey_by_id.sql',
      path: 'backend/functions/_backend/utils/queries/hono_middleware/find_active_apikey_by_id.sql',
      query: findActiveApikeyById,
    },
    {
      name: 'find_active_apikey_by_id_rows.sql',
      path: 'backend/functions/_backend/utils/queries/supabase/find_active_apikey_by_id_rows.sql',
      query: findActiveApikeyByIdRows,
    },
    {
      name: 'check_active_platform_impersonation.sql',
      path: 'backend/functions/_backend/utils/queries/jwt_mfa_assurance/check_active_platform_impersonation.sql',
      query: checkActivePlatformImpersonation,
    },
  ]

  it.each(querySpecs)('$name contains no now() or CURRENT_TIMESTAMP and keeps readOnly: true', ({ path, query }) => {
    const fileSql = readFileSync(path, 'utf8')
    expect(fileSql).not.toMatch(VOLATILE_TIME_SQL_RE)
    expect(query.sql).not.toMatch(VOLATILE_TIME_SQL_RE)
    expect(query.readOnly).toBe(true)
  })
})

describe('TypeScript expiry helpers match SQL `expires_at > now()` semantics', () => {
  it('evaluates isApiKeyExpired across null, future, exact boundary, past, Date, and invalid inputs', () => {
    expect(isApiKeyExpired(null, FIXED_NOW_MS)).toBe(false)
    expect(isApiKeyExpired(undefined, FIXED_NOW_MS)).toBe(false)
    expect(isApiKeyExpired(new Date(FIXED_NOW_MS + 1), FIXED_NOW_MS)).toBe(false)
    expect(isApiKeyExpired(new Date(FIXED_NOW_MS + 1).toISOString(), FIXED_NOW_MS)).toBe(false)
    expect(isApiKeyExpired('2026-12-30 12:00:01+00', FIXED_NOW_MS)).toBe(false)

    // Exact equality (expires_at === now) is expired, matching SQL `expires_at > now()`.
    expect(isApiKeyExpired(new Date(FIXED_NOW_MS), FIXED_NOW_MS)).toBe(true)
    expect(isApiKeyExpired(new Date(FIXED_NOW_MS).toISOString(), FIXED_NOW_MS)).toBe(true)
    expect(isApiKeyExpired(new Date(FIXED_NOW_MS - 1), FIXED_NOW_MS)).toBe(true)
    expect(isApiKeyExpired(new Date(FIXED_NOW_MS - 1).toISOString(), FIXED_NOW_MS)).toBe(true)
    expect(isApiKeyExpired('2026-12-30 11:59:59+00', FIXED_NOW_MS)).toBe(true)

    // Invalid timestamps fail closed.
    expect(isApiKeyExpired('not-a-timestamp', FIXED_NOW_MS)).toBe(true)
    expect(isApiKeyExpired('', FIXED_NOW_MS)).toBe(true)
    expect(isApiKeyExpired(new Date('invalid'), FIXED_NOW_MS)).toBe(true)
  })

  it('evaluates isTimestampAfterNow across null, future, exact boundary, past, Date, and invalid inputs', () => {
    expect(isTimestampAfterNow(null, FIXED_NOW_MS)).toBe(false)
    expect(isTimestampAfterNow(undefined, FIXED_NOW_MS)).toBe(false)
    expect(isTimestampAfterNow(new Date(FIXED_NOW_MS + 1), FIXED_NOW_MS)).toBe(true)
    expect(isTimestampAfterNow(new Date(FIXED_NOW_MS + 1).toISOString(), FIXED_NOW_MS)).toBe(true)

    // Exact equality (expires_at === now) is inactive, matching SQL `s.expires_at > now()`.
    expect(isTimestampAfterNow(new Date(FIXED_NOW_MS), FIXED_NOW_MS)).toBe(false)
    expect(isTimestampAfterNow(new Date(FIXED_NOW_MS).toISOString(), FIXED_NOW_MS)).toBe(false)
    expect(isTimestampAfterNow(new Date(FIXED_NOW_MS - 1), FIXED_NOW_MS)).toBe(false)
    expect(isTimestampAfterNow(new Date(FIXED_NOW_MS - 1).toISOString(), FIXED_NOW_MS)).toBe(false)

    // Invalid timestamps fail closed.
    expect(isTimestampAfterNow('not-a-timestamp', FIXED_NOW_MS)).toBe(false)
    expect(isTimestampAfterNow(new Date('invalid'), FIXED_NOW_MS)).toBe(false)
  })
})

describe('checkKey, checkKeyById, and middlewareKey preserve API key expiry enforcement in TS', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW_MS)
    getPgClientMock.mockImplementation(async () => mockPgClient(queryMock))
    getPgExecutorMock.mockImplementation(() => mockPgExecutor(queryMock))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['null expires_at', null, true],
    ['future expires_at', new Date(FIXED_NOW_MS + 60_000).toISOString(), true],
    ['exact boundary expires_at === now', new Date(FIXED_NOW_MS).toISOString(), false],
    ['past expires_at', new Date(FIXED_NOW_MS - 1).toISOString(), false],
  ])('checkKeyById handles %s identically to SQL expiry filtering', async (_label, expiresAt, expectedActive) => {
    queryMock.mockResolvedValueOnce({ rows: [makeApiKeyRow({ expires_at: expiresAt })] })
    const result = await checkKeyById(createContext(), 42, USER_ID)

    expect(queryMock.mock.calls[0]?.[0]).not.toMatch(VOLATILE_TIME_SQL_RE)
    if (expectedActive) {
      expect(result).toMatchObject({ id: 42, user_id: USER_ID, expires_at: expiresAt })
    }
    else {
      expect(result).toBeNull()
    }
  })

  it('checkKeyById returns null when key is revoked/deleted (no row returned)', async () => {
    queryMock.mockResolvedValueOnce({ rows: [] })
    await expect(checkKeyById(createContext(), 42, USER_ID)).resolves.toBeNull()
  })

  it.each([
    ['null expires_at', null, true],
    ['future expires_at', new Date(FIXED_NOW_MS + 60_000).toISOString(), true],
    ['exact boundary expires_at === now', new Date(FIXED_NOW_MS).toISOString(), false],
    ['past expires_at', new Date(FIXED_NOW_MS - 1).toISOString(), false],
  ])('checkKey handles %s identically', async (_label, expiresAt, expectedActive) => {
    queryMock.mockResolvedValueOnce({ rows: [makeApiKeyRow({ expires_at: expiresAt })] })
    const result = await checkKey(createContext(), 'capgo_00000000-0000-4000-8000-000000000042')

    if (expectedActive) {
      expect(result).toMatchObject({ id: 42, user_id: USER_ID, expires_at: expiresAt })
    }
    else {
      expect(result).toBeNull()
    }
  })

  it.each([
    ['past expires_at', new Date(FIXED_NOW_MS - 1000).toISOString()],
    ['exact boundary expires_at === now', new Date(FIXED_NOW_MS).toISOString()],
  ])('middlewareKey rejects expired parent key (%s) with 401 invalid_apikey', async (_label, expiresAt) => {
    queryMock.mockResolvedValueOnce({ rows: [makeApiKeyRow({ id: 10n, rbac_id: PARENT_RBAC_ID, expires_at: expiresAt })] })

    const response = await createMiddlewareKeyApp().fetch(new Request('http://localhost/', {
      headers: { capgkey: 'capgo_00000000-0000-4000-8000-000000000010' },
    }))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_apikey' })
    expect(recordFailedAuthMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['past expires_at', new Date(FIXED_NOW_MS - 1000).toISOString()],
    ['exact boundary expires_at === now', new Date(FIXED_NOW_MS).toISOString()],
  ])('middlewareKey rejects expired subkey (%s) in checkKeyByIdPg with 401 invalid_subkey', async (_label, subkeyExpiresAt) => {
    queryMock
      .mockResolvedValueOnce({ rows: [makeApiKeyRow({ id: 10n, rbac_id: PARENT_RBAC_ID, expires_at: null })] })
      .mockResolvedValueOnce({ rows: [makeApiKeyRow({ id: 42n, rbac_id: SUBKEY_RBAC_ID, expires_at: subkeyExpiresAt })] })

    const response = await createMiddlewareKeyApp().fetch(new Request('http://localhost/', {
      headers: {
        'capgkey': 'capgo_00000000-0000-4000-8000-000000000010',
        'x-limited-key-id': '42',
      },
    }))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_subkey' })
  })

  it('middlewareKey rejects missing/revoked subkey in checkKeyByIdPg with 401 invalid_subkey', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [makeApiKeyRow({ id: 10n, rbac_id: PARENT_RBAC_ID, expires_at: null })] })
      .mockResolvedValueOnce({ rows: [] })

    const response = await createMiddlewareKeyApp().fetch(new Request('http://localhost/', {
      headers: {
        'capgkey': 'capgo_00000000-0000-4000-8000-000000000010',
        'x-limited-key-id': '42',
      },
    }))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_subkey' })
  })

  it.each([
    ['null expires_at', null],
    ['future expires_at', new Date(FIXED_NOW_MS + 60_000).toISOString()],
  ])('middlewareKey accepts active subkey (%s) in checkKeyByIdPg', async (_label, subkeyExpiresAt) => {
    queryMock
      .mockResolvedValueOnce({ rows: [makeApiKeyRow({ id: 10n, rbac_id: PARENT_RBAC_ID, expires_at: null })] })
      .mockResolvedValueOnce({ rows: [makeApiKeyRow({ id: 42n, rbac_id: SUBKEY_RBAC_ID, expires_at: subkeyExpiresAt })] })
      .mockResolvedValueOnce({ rows: [{ can_delegate: true }] })
      .mockResolvedValueOnce({ rows: [{ is_limited: true }] })

    const response = await createMiddlewareKeyApp().fetch(new Request('http://localhost/', {
      headers: {
        'capgkey': 'capgo_00000000-0000-4000-8000-000000000010',
        'x-limited-key-id': '42',
      },
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      status: 'ok',
      apikeyId: 42,
      subkeyId: 42,
    })
  })
})
