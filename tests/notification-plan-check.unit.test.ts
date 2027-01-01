import { describe, expect, it, vi } from 'vitest'
import { isOrgPlanStillValid } from '../backend/functions/_backend/utils/notification_plan_check.ts'
import { getPgExecutor } from '../backend/functions/_backend/utils/pg.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn(error => error),
}))

// Replays the plan lookup with the given rows inside a real PgExecutor transaction,
// or throws on the SELECT to simulate a database failure.
function fakeDb(result: () => Promise<Record<string, unknown>[]>) {
  const statements: string[] = []
  const query = vi.fn(async (sql: string) => {
    statements.push(sql)
    if (/^(?:BEGIN\b|COMMIT\b|ROLLBACK\b)/i.test(sql.trimStart()))
      return { rows: [] }
    expect(sql).toContain('AS plan_valid')
    return { rows: await result() }
  })
  return { db: getPgExecutor(mockPgClient(query) as any, { logger: false }), query, statements }
}

const c = { get: () => 'req-1' } as any

describe('isOrgPlanStillValid', () => {
  it('is true when the app owner plan is valid and runs inside an explicit transaction', async () => {
    const { db, statements } = fakeDb(async () => [{ owner_org: 'org-1', plan_valid: true }])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(true)
    expect(statements).toHaveLength(3)
    expect(statements[0]).toMatch(/^BEGIN READ ONLY\b/)
    expect(statements[1]).toContain('AS plan_valid')
    expect(statements[2]).toBe('COMMIT')
  })

  it('is false when the app now belongs to another org', async () => {
    const { db } = fakeDb(async () => [{ owner_org: 'org-2', plan_valid: true }])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
  })

  it('is false when the plan is not valid', async () => {
    const { db } = fakeDb(async () => [{ owner_org: 'org-1', plan_valid: false }])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
  })

  it('is false when the app no longer exists', async () => {
    const { db } = fakeDb(async () => [])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
  })

  it('rolls back and returns false when the lookup fails so the notice is still delivered', async () => {
    const { db, statements } = fakeDb(async () => { throw new Error('db down') })
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
    expect(statements).toHaveLength(3)
    expect(statements[0]).toMatch(/^BEGIN READ ONLY\b/)
    expect(statements[1]).toContain('AS plan_valid')
    expect(statements[2]).toBe('ROLLBACK')
  })
})
