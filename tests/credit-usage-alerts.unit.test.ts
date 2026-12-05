import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onError } from '../supabase/functions/_backend/utils/on_error.ts'

const {
  closeClientMock,
  getDrizzleClientMock,
  getPgClientMock,
  sendEventToTrackingMock,
  sendNotifToOrgMembersMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  getDrizzleClientMock: vi.fn(),
  getPgClientMock: vi.fn(),
  sendEventToTrackingMock: vi.fn(),
  sendNotifToOrgMembersMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getDrizzleClient: getDrizzleClientMock,
  getPgClient: getPgClientMock,
}))

vi.mock('../supabase/functions/_backend/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembers: sendNotifToOrgMembersMock,
}))

vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: sendEventToTrackingMock,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => (error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) }),
}))

const TEST_API_SECRET = 'test-credit-usage-alerts-secret'
const fakePgClient = { id: 'pg-client' }
const fakeDrizzleClient = { id: 'drizzle-client' }

async function makeApp() {
  const { app } = await import('../supabase/functions/_backend/triggers/credit_usage_alerts.ts')
  const root = new Hono()
  root.onError(onError('credit_usage_alerts'))
  root.route('/', app)
  return root
}

async function postAlert(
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

describe('triggers/credit_usage_alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('API_SECRET', TEST_API_SECRET)
    getPgClientMock.mockResolvedValue(fakePgClient)
    getDrizzleClientMock.mockReturnValue(fakeDrizzleClient)
    sendNotifToOrgMembersMock.mockResolvedValue(true)
    sendEventToTrackingMock.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('rejects requests without the apisecret header', async () => {
    const res = await postAlert({ org_id: 'org-1', threshold: 50 }, {})
    const json = await res.json() as { error: string }
    expect(res.status).toBe(400)
    expect(json.error).toBe('cannot_find_authorization_secret')
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it('rejects requests with an invalid apisecret header', async () => {
    const res = await postAlert({ org_id: 'org-1', threshold: 50 }, { apisecret: 'wrong-secret' })
    const json = await res.json() as { error: string }
    expect(res.status).toBe(400)
    expect(json.error).toBe('invalid_api_secret')
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it('rejects missing org_id or non-numeric threshold', async () => {
    const missingOrg = await postAlert({ threshold: 50 })
    expect(missingOrg.status).toBe(400)
    expect((await missingOrg.json() as { error: string }).error).toBe('invalid_payload')

    const nanThreshold = await postAlert({ org_id: 'org-1', threshold: 'not-a-number' })
    expect(nanThreshold.status).toBe(400)
    expect((await nanThreshold.json() as { error: string }).error).toBe('invalid_payload')
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it.each([0, 25, 80, 110])('rejects unsupported threshold %i', async (threshold) => {
    const res = await postAlert({ org_id: 'org-1', threshold })
    const json = await res.json() as { error: string }
    expect(res.status).toBe(400)
    expect(json.error).toBe('unsupported_threshold')
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it.each([
    [50, 'org:credits_usage_50_percent'],
    [75, 'org:credits_usage_75_percent'],
    [90, 'org:credits_usage_90_percent'],
    [100, 'org:credits_usage_100_percent'],
  ])('maps threshold %i to %s, clamps percent_used, and emits tracking when sent', async (threshold, expectedEvent) => {
    const res = await postAlert({
      org_id: 'org-test-123',
      threshold,
      percent_used: 142.8,
      total_credits: 5000,
      available_credits: 120,
      alert_cycle: 3,
      transaction_id: 99,
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })

    expect(getPgClientMock).toHaveBeenCalledWith(expect.anything(), true)
    expect(sendNotifToOrgMembersMock).toHaveBeenCalledWith(
      expect.anything(),
      expectedEvent,
      'credit_usage',
      {
        percent: 100,
        total_credits: 5000,
        available_credits: 120,
        alert_cycle: 3,
        transaction_id: 99,
        threshold,
      },
      'org-test-123',
      `3:${threshold}`,
      '0 0 1 * *',
      fakeDrizzleClient,
    )
    expect(sendEventToTrackingMock).toHaveBeenCalledWith(expect.anything(), {
      channel: 'usage',
      event: `Credit usage ${threshold}%+`,
      user_id: 'org-test-123',
      groups: { organization: 'org-test-123' },
      tags: {
        alert_cycle: '3',
        percent_used: '100.00',
        threshold: String(threshold),
      },
    })
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), fakePgClient)
  })

  it('defaults optional numeric fields and skips tracking when notification is deduplicated', async () => {
    sendNotifToOrgMembersMock.mockResolvedValueOnce(false)

    const res = await postAlert({
      org_id: 'org-dedup',
      threshold: 75,
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
    expect(sendNotifToOrgMembersMock).toHaveBeenCalledWith(
      expect.anything(),
      'org:credits_usage_75_percent',
      'credit_usage',
      {
        percent: 0,
        total_credits: 0,
        available_credits: 0,
        alert_cycle: 1,
        transaction_id: undefined,
        threshold: 75,
      },
      'org-dedup',
      '1:75',
      '0 0 1 * *',
      fakeDrizzleClient,
    )
    expect(sendEventToTrackingMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('always closes the pg client when sending notifications throws', async () => {
    sendNotifToOrgMembersMock.mockRejectedValueOnce(new Error('smtp_unavailable'))

    const res = await postAlert({
      org_id: 'org-fail',
      threshold: 90,
      percent_used: 91.4,
    })

    expect(res.status).toBe(500)
    expect(sendEventToTrackingMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledWith(expect.anything(), fakePgClient)
  })
})
