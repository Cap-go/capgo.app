import type { PostgresClient } from 'reylo'
import type { ConsoleQueryRequest } from '../backend/functions/_backend/private/console_query_sql.ts'
import type { JWTClaims } from '../backend/functions/_backend/utils/hono.ts'
import { describe, expect, it, vi } from 'vitest'
import { runConsoleQuery } from '../backend/functions/_backend/private/console_query_run.ts'
import { assertSessionNotReset, isSessionReset, lockAndAssertSessionNotReset } from '../backend/functions/_backend/utils/session_reset.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => ({}),
  closeClient: async () => {},
  withPgTransaction: async (_pool: unknown, run: (client: unknown) => Promise<unknown>) => await run(mocks.client),
}))
vi.mock('../backend/functions/_backend/private/console_query_sql.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/private/console_query_sql.ts')>(),
  compileConsoleQuery: () => ({ text: 'COMPILED', values: [], cardinality: 'many', head: false, count: false, kind: 'rpc', returnsSet: false }),
}))

const USER = '00000000-0000-4000-8000-000000000001'
const RESET_AT = 1_700_000_000

function client(validAfter: number | null) {
  const texts: string[] = []
  const pg = mockPgClient(async (text: string) => {
    texts.push(text)
    if (text.includes('valid_after'))
      return { rows: [{ valid_after: validAfter }] }
    // The console query catalog, then the compiled query.
    return { rows: [{ columns: null, foreign_keys: null, functions: null }] }
  }) as unknown as PostgresClient
  return { pg, texts }
}
const session = (iat?: number) => ({ authType: 'jwt' as const, userId: USER, claims: { sub: USER, iat } as JWTClaims })

describe('session reset check in a write transaction', () => {
  it('compares the token with the reset time', async () => {
    await expect(isSessionReset(client(null).pg, session(RESET_AT))).resolves.toBe(false)
    await expect(isSessionReset(client(RESET_AT).pg, session(RESET_AT - 1))).resolves.toBe(true)
    await expect(isSessionReset(client(RESET_AT).pg, session(RESET_AT))).resolves.toBe(true)
    await expect(isSessionReset(client(RESET_AT).pg, session(RESET_AT + 1))).resolves.toBe(false)
    await expect(isSessionReset(client(RESET_AT).pg, session())).resolves.toBe(true)
  })

  it('answers the same 401 as the auth middleware', async () => {
    await expect(assertSessionNotReset(client(RESET_AT).pg, session(RESET_AT))).rejects.toMatchObject({ status: 401 })
    await expect(lockAndAssertSessionNotReset(client(RESET_AT).pg, session(RESET_AT))).rejects.toMatchObject({ status: 401 })
    await expect(lockAndAssertSessionNotReset(client(null).pg, session(RESET_AT))).resolves.toBeUndefined()
  })

  it('leaves API keys to their own lookup', async () => {
    const { pg, texts } = client(RESET_AT)
    await lockAndAssertSessionNotReset(pg, { authType: 'apikey', userId: USER })
    await expect(isSessionReset(pg, { authType: 'apikey', userId: USER })).resolves.toBe(false)
    expect(texts).toEqual([])
  })

  it.each<[string, Pick<ConsoleQueryRequest, 'kind' | 'name' | 'operations'>, boolean]>([
    ['a granting rpc', { kind: 'rpc', name: 'accept_invitation_to_org', operations: [] }, true],
    ['an account deletion', { kind: 'rpc', name: 'delete_user', operations: [] }, true],
    ['a table write', { kind: 'table', name: 'orgs', operations: [{ method: 'insert', args: [{}] }] }, true],
    ['a read rpc', { kind: 'rpc', name: 'get_orgs_v7', operations: [] }, false],
    ['a table read', { kind: 'table', name: 'orgs', operations: [{ method: 'select', args: ['id'] }] }, false],
  ])('checks a console write that gives access, not a read: %s', async (_name, request, checked) => {
    const { pg, texts } = client(RESET_AT)
    mocks.client = pg
    const result = await runConsoleQuery({ get: () => 'request' } as never, { args: [], ...request } as ConsoleQueryRequest, { role: 'authenticated', claims: session(RESET_AT).claims })
    expect(texts.includes('COMPILED')).toBe(!checked)
    expect(texts.some(text => text.includes('FROM public.user_security'))).toBe(checked)
    if (checked)
      expect(result).toMatchObject({ data: null, error: { code: 'PGRST301' }, status: 401 })
  })
})
