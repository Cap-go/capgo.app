import { describe, expect, it, vi } from 'vitest'
import { isOrgPlanStillValid } from '../supabase/functions/_backend/utils/notification_plan_check.ts'

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn(error => error),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  buildPlanValidationExpression: vi.fn(() => 'plan-expression'),
}))

function fakeDrizzle(result: () => Promise<unknown[]>) {
  const chain = { from: vi.fn(), where: vi.fn(), limit: vi.fn(result) }
  chain.from.mockReturnValue(chain)
  chain.where.mockReturnValue(chain)
  return { select: vi.fn(() => chain) } as any
}

const c = { get: () => 'req-1' } as any

describe('isOrgPlanStillValid', () => {
  it('is true when the app owner plan is valid', async () => {
    const db = fakeDrizzle(async () => [{ plan_valid: true }])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(true)
    expect(db.select).toHaveBeenCalledTimes(1)
  })

  it('is false when the plan is not valid', async () => {
    const db = fakeDrizzle(async () => [{ plan_valid: false }])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
  })

  it('is false when the app no longer exists', async () => {
    const db = fakeDrizzle(async () => [])
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
  })

  it('is false when the lookup fails so the notice is still delivered', async () => {
    const db = fakeDrizzle(async () => { throw new Error('db down') })
    await expect(isOrgPlanStillValid(c, db, 'org-1', 'com.test.app')).resolves.toBe(false)
  })
})
