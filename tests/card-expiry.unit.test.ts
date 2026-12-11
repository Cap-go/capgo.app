import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cardDaysLeft, cardExpiryOffset, notifyCardExpiring } from '../supabase/functions/_backend/utils/card_expiry.ts'

const mocks = vi.hoisted(() => ({
  findPlan: vi.fn(),
  savedCards: vi.fn(),
  track: vi.fn(),
}))

vi.mock('hono/adapter', async importOriginal => ({
  ...await importOriginal<typeof import('hono/adapter')>(),
  env: (ctx: { env: Record<string, string> }) => ctx.env,
}))
vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', () => ({ findPlanByProductId: mocks.findPlan }))
vi.mock('../supabase/functions/_backend/utils/stripe_in_app.ts', () => ({
  getInAppBillingContext: async () => ({}),
  getSavedCards: mocks.savedCards,
}))
vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({ sendEventToTracking: mocks.track }))

const c = { get: () => 'test-request-id', env: { WEBAPP_URL: 'https://console.example.com' } } as any
const orgId = '11111111-1111-4111-8111-111111111111'
const org = { customer_id: 'cus_synthetic', stripe_info: { product_id: 'prod_synthetic_team' } }
// A 12/2026 card works through 2026-12-31 (UTC).
const card = { id: 'pm_synthetic', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2026 }

describe('card expiry steps', () => {
  it.concurrent('counts days to the end of the expiry month, across the year end', () => {
    expect(cardDaysLeft(12, 2026, new Date('2026-12-01T00:00:00Z'))).toBe(31)
    expect(cardDaysLeft(12, 2026, new Date('2026-12-31T10:00:00Z'))).toBe(1)
    expect(cardDaysLeft(12, 2026, new Date('2027-01-01T00:00:00Z'))).toBe(0)
    expect(cardDaysLeft(2, 2027, new Date('2027-02-01T00:00:00Z'))).toBe(28)
  })

  it.concurrent.each([
    [45, null],
    [31, null],
    [30, 30],
    [21, 30],
    [20, 20],
    [11, 20],
    [10, 10],
    [6, 10],
    [5, 5],
    [2, 5],
    [1, 1],
    [0, 0],
    [-6, 0],
    [-7, null],
    [-400, null],
  ])('%i days left -> step %s', (daysLeft, expected) => {
    expect(cardExpiryOffset(daysLeft)).toBe(expected)
  })
})

describe('notifyCardExpiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findPlan.mockResolvedValue({ data: { name: 'Team' }, error: null })
    mocks.savedCards.mockResolvedValue({ card, backupCard: null })
  })

  it('emits the current step once per card, with the console card form link', async () => {
    await notifyCardExpiring(c, orgId, org, new Date('2026-12-26T08:00:00Z'))
    expect(mocks.track).toHaveBeenCalledOnce()
    const [, payload, options] = mocks.track.mock.calls[0]
    expect(options).toEqual({ background: false })
    expect(payload.bento).toMatchObject({
      event: 'org:card_expiring',
      once: true,
      audience: 'billing',
      uniqId: 'card_expiring:pm_synthetic:2026-12:10',
      data: {
        expiry_offset: 10,
        days_until_expiry: 6,
        expiration_date: '12/2026',
        card_last4: '4242',
        billing_url: `https://console.example.com/settings/organization/billing?oid=${orgId}&action=update_card`,
      },
    })
  })

  it('sends nothing to Enterprise plans', async () => {
    mocks.findPlan.mockResolvedValue({ data: { name: 'Enterprise' }, error: null })
    await notifyCardExpiring(c, orgId, org, new Date('2026-12-26T08:00:00Z'))
    expect(mocks.savedCards).not.toHaveBeenCalled()
    expect(mocks.track).not.toHaveBeenCalled()
  })

  it('sends nothing when no step is due or there is no card', async () => {
    await notifyCardExpiring(c, orgId, org, new Date('2026-10-01T08:00:00Z'))
    mocks.savedCards.mockResolvedValue({ card: null, backupCard: null })
    await notifyCardExpiring(c, orgId, org, new Date('2026-12-26T08:00:00Z'))
    expect(mocks.track).not.toHaveBeenCalled()
  })
})
