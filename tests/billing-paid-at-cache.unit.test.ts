import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

const mocks = vi.hoisted(() => {
  const maybeSingle = vi.fn().mockResolvedValue({ data: { stripe_info: null }, error: null })
  const eq = vi.fn(() => ({ maybeSingle }))
  const select = vi.fn(() => ({ eq }))
  const from = vi.fn(() => ({ select }))
  return { getTrialEligibility: vi.fn(), from, maybeSingle, useConsole: vi.fn(() => ({ from })) }
})

vi.mock('../src/services/stripe', () => ({ getTrialEligibility: mocks.getTrialEligibility }))
vi.mock('../src/services/console', () => ({ useConsole: mocks.useConsole }))

describe('billing paid-at cache', () => {
  beforeEach(() => {
    mocks.from.mockClear()
    mocks.maybeSingle.mockReset().mockResolvedValue({ data: { stripe_info: null }, error: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('checks delayed provisioning with the server and retries an unknown verdict', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())
    const trial = '2026-01-03T00:00:00Z'
    mocks.maybeSingle.mockResolvedValue({
      data: { created_at: '2026-01-01T00:00:00Z', stripe_info: { created_at: trial, trial_at: trial, paid_at: null, status: 'canceled', canceled_at: trial, subscription_id: null } },
      error: null,
    })
    mocks.getTrialEligibility.mockResolvedValueOnce({}).mockResolvedValueOnce({ requiresCardForTrial: true })
    const first = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(first.billingLookupFailed.value).toBe(true))
    expect(first.paidAt.value).toBeUndefined()
    const second = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(second.trialSkipped.value).toBe(true))
    expect(mocks.getTrialEligibility).toHaveBeenCalledWith(orgId.value)
  })

  it('reuses a recent successful lookup for the same organization', async () => {
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())

    const first = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(first.paidAt.value).toBeNull())

    const second = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(second.paidAt.value).toBeNull())

    expect(mocks.from).toHaveBeenCalledTimes(1)
  })

  it('shares one in-flight lookup between concurrent callers for the same organization', async () => {
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())

    const first = useBillingPaidAt(orgId)
    const second = useBillingPaidAt(orgId)
    await vi.waitFor(() => {
      expect(first.paidAt.value).toBeNull()
      expect(second.paidAt.value).toBeNull()
    })

    expect(mocks.from).toHaveBeenCalledTimes(1)
  })

  it('refreshes the lookup after five minutes', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(0)
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())

    const first = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(first.paidAt.value).toBeNull())

    now.mockReturnValue(5 * 60 * 1000 + 1)
    const second = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(second.paidAt.value).toBeNull())

    expect(mocks.from).toHaveBeenCalledTimes(2)
  })

  it('invalidates cached paid-at/trial-skipped entries on demand', async () => {
    const { invalidateBillingPaidAtCache, useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())

    const first = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(first.paidAt.value).toBeNull())
    expect(mocks.from).toHaveBeenCalledTimes(1)

    invalidateBillingPaidAtCache(orgId.value)
    const second = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(second.paidAt.value).toBeNull())
    expect(mocks.from).toHaveBeenCalledTimes(2)
  })

  it('refreshes mounted consumers and discards late results after activation', async () => {
    const { invalidateBillingPaidAtCache, useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())
    const old = Promise.withResolvers<unknown>()
    mocks.maybeSingle.mockReturnValueOnce(old.promise)
    const mounted = useBillingPaidAt(orgId)
    invalidateBillingPaidAtCache(orgId.value)
    await vi.waitFor(() => expect(mounted.paidAt.value).toBeNull())
    const now = new Date().toISOString()
    old.resolve({ data: { created_at: now, stripe_info: { paid_at: null, trial_at: now } }, error: null })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(mounted.trialSkipped.value).toBe(false)
    expect(useBillingPaidAt(orgId).trialSkipped.value).toBe(false)
    expect(mocks.from).toHaveBeenCalledTimes(2)
  })

  it('does not cache failed lookups', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.maybeSingle.mockResolvedValue({ data: null, error: { message: 'lookup failed' } })
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const orgId = ref(crypto.randomUUID())

    const first = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(first.billingLookupFailed.value).toBe(true))

    const second = useBillingPaidAt(orgId)
    await vi.waitFor(() => expect(second.billingLookupFailed.value).toBe(true))

    expect(mocks.from).toHaveBeenCalledTimes(2)
  })

  it('flags orgs that never paid and had a zero-length trial', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: { created_at: '2026-10-20T12:00:00.000Z', stripe_info: { paid_at: null, trial_at: '2026-10-20T12:00:00.000Z' } }, error: null })
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const result = useBillingPaidAt(ref(crypto.randomUUID()))

    await vi.waitFor(() => expect(result.paidAt.value).toBeNull())
    expect(result.trialSkipped.value).toBe(true)
  })

  it('does not flag a churned direct-offer customer that already paid', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: { created_at: '2026-10-20T12:00:00.000Z', stripe_info: { paid_at: '2026-10-21T08:00:00.000Z', trial_at: '2026-10-20T12:00:00.000Z' } }, error: null })
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const result = useBillingPaidAt(ref(crypto.randomUUID()))

    await vi.waitFor(() => expect(result.paidAt.value).toBe('2026-10-21T08:00:00.000Z'))
    expect(result.trialSkipped.value).toBe(false)
  })

  it('does not flag a standard 15-day trial', async () => {
    mocks.maybeSingle.mockResolvedValue({ data: { created_at: '2026-10-20T12:00:00.000Z', stripe_info: { paid_at: null, trial_at: '2026-11-04T12:00:00.000Z' } }, error: null })
    const { useBillingPaidAt } = await import('../src/composables/useBillingPaidAt')
    const result = useBillingPaidAt(ref(crypto.randomUUID()))

    await vi.waitFor(() => expect(result.paidAt.value).toBeNull())
    expect(result.trialSkipped.value).toBe(false)
  })
})
