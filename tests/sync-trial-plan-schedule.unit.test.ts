import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onError } from '../supabase/functions/_backend/utils/on_error.ts'

const { syncTrialPlanScheduleForCustomerMock } = vi.hoisted(() => ({
  syncTrialPlanScheduleForCustomerMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/stripe_trial_plan.ts', () => ({
  syncTrialPlanScheduleForCustomer: syncTrialPlanScheduleForCustomerMock,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => (error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) }),
}))

const TEST_API_SECRET = 'test-sync-trial-plan-secret'

async function makeApp() {
  const { app } = await import('../supabase/functions/_backend/triggers/sync_trial_plan_schedule.ts')
  const root = new Hono()
  root.onError(onError('sync_trial_plan_schedule'))
  root.route('/', app)
  return root
}

async function postSync(
  body: Record<string, unknown>,
  headers: Record<string, string> = { apisecret: TEST_API_SECRET },
) {
  const root = await makeApp()
  return root.fetch(
    new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
    { API_SECRET: TEST_API_SECRET },
  )
}

describe('triggers/sync_trial_plan_schedule', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('API_SECRET', TEST_API_SECRET)
    syncTrialPlanScheduleForCustomerMock.mockResolvedValue('updated')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('rejects requests without apisecret or with a mismatched apisecret', async () => {
    const missing = await postSync({ customerId: 'cus_123', trialAt: null }, {})
    expect(missing.status).toBe(400)
    expect((await missing.json() as { error: string }).error).toBe('cannot_find_authorization_secret')

    const wrong = await postSync({ customerId: 'cus_123', trialAt: null }, { apisecret: 'wrong' })
    expect(wrong.status).toBe(400)
    expect((await wrong.json() as { error: string }).error).toBe('invalid_api_secret')
    expect(syncTrialPlanScheduleForCustomerMock).not.toHaveBeenCalled()
  })

  it('validates required customerId, required trialAt, and parseable trialAt timestamp', async () => {
    const missingCustomer = await postSync({ trialAt: '2026-12-20T00:00:00.000Z' })
    expect(missingCustomer.status).toBe(400)
    expect((await missingCustomer.json() as { error: string }).error).toBe('invalid_body')

    const missingTrialAt = await postSync({ customerId: 'cus_123' })
    expect(missingTrialAt.status).toBe(400)
    expect((await missingTrialAt.json() as { error: string }).error).toBe('invalid_body')

    const invalidDate = await postSync({ customerId: 'cus_123', trialAt: 'not-a-timestamp' })
    expect(invalidDate.status).toBe(400)
    expect((await invalidDate.json() as { error: string }).error).toBe('invalid_body')
    expect(syncTrialPlanScheduleForCustomerMock).not.toHaveBeenCalled()
  })

  it('forwards valid ISO trialAt and returns { status: ok, result }', async () => {
    const trialAt = '2026-12-31T12:00:00.000Z'
    syncTrialPlanScheduleForCustomerMock.mockResolvedValueOnce('rescheduled')

    const res = await postSync({ customerId: 'cus_iso_1', trialAt })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', result: 'rescheduled' })
    expect(syncTrialPlanScheduleForCustomerMock).toHaveBeenCalledWith(expect.anything(), 'cus_iso_1', trialAt)
  })

  it('accepts trialAt: null to clear or cancel trial schedules', async () => {
    syncTrialPlanScheduleForCustomerMock.mockResolvedValueOnce('noop')

    const res = await postSync({ customerId: 'cus_null_1', trialAt: null })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok', result: 'noop' })
    expect(syncTrialPlanScheduleForCustomerMock).toHaveBeenCalledWith(expect.anything(), 'cus_null_1', null)
  })

  it('returns trial_plan_schedule_sync_failed when sync reports failed', async () => {
    syncTrialPlanScheduleForCustomerMock.mockResolvedValueOnce('failed')

    const res = await postSync({ customerId: 'cus_fail_1', trialAt: '2026-12-31T12:00:00.000Z' })
    expect(res.status).toBe(400)
    expect((await res.json() as { error: string }).error).toBe('trial_plan_schedule_sync_failed')
  })

  it('propagates unexpected errors from syncTrialPlanScheduleForCustomer', async () => {
    syncTrialPlanScheduleForCustomerMock.mockRejectedValueOnce(new Error('stripe_rate_limited'))

    const res = await postSync({ customerId: 'cus_err_1', trialAt: '2026-12-31T12:00:00.000Z' })
    expect(res.status).toBe(500)
  })
})
