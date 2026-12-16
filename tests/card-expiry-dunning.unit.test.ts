import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  cloudlogErr: vi.fn(),
  sendEventToTracking: vi.fn(async () => undefined),
  getBillingAccountForCustomer: vi.fn(async () => 'ee' as const),
  isStripeConfiguredForAccount: vi.fn(() => true),
  customerRetrieve: vi.fn(),
  findPlanByProductId: vi.fn(async (_c: unknown, productId: string) => ({ data: productId === 'prod_enterprise' ? { name: 'Enterprise' } : { name: 'Team' }, error: null })),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlogErr: mocks.cloudlogErr,
}))

vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: mocks.sendEventToTracking,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_billing.ts')>()
  return {
    ...actual,
    getBillingAccountForCustomer: mocks.getBillingAccountForCustomer,
    isStripeConfiguredForAccount: mocks.isStripeConfiguredForAccount,
    findPlanByProductId: mocks.findPlanByProductId,
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({
  getStripe: vi.fn(() => ({
    customers: { retrieve: mocks.customerRetrieve },
  })),
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  getEnv: vi.fn((_c: unknown, key: string) => key === 'WEBAPP_URL' ? 'https://console.capgo.app' : ''),
}))

const {
  buildCardExpiringUniqId,
  CARD_EXPIRY_DUNNING_DAYS,
  checkExpiringPaymentMethodForOrg,
  daysUntilCardExpiry,
  extractCardFromLegacySource,
  extractCardFromPaymentMethod,
  getCardExpiryDunningBucket,
  notifyExpiringCard,
} = await import('../supabase/functions/_backend/utils/card_expiry_dunning.ts')

function makeContext() {
  return { get: (key: string) => key === 'requestId' ? 'req-dunning-test' : undefined } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sendEventToTracking.mockResolvedValue(undefined)
  mocks.getBillingAccountForCustomer.mockResolvedValue('ee')
  mocks.isStripeConfiguredForAccount.mockReturnValue(true)
})

describe('card expiry dunning schedule (30, 20, 10, 5, 1 days)', () => {
  it('maps remaining days to the exact 30/20/10/5/1 dunning ladder', () => {
    expect([...CARD_EXPIRY_DUNNING_DAYS]).toEqual([30, 20, 10, 5, 1])

    // Card expires June 2026 -> last valid day is 2026-06-30 UTC.
    expect(daysUntilCardExpiry(6, 2026, new Date('2026-05-30T12:00:00Z'))).toBe(31)
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-05-30T12:00:00Z'))).toBeNull()

    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-05-31T12:00:00Z'))).toEqual({ bucket: 30, daysUntilExpiry: 30 })
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-06-10T12:00:00Z'))).toEqual({ bucket: 20, daysUntilExpiry: 20 })
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-06-20T12:00:00Z'))).toEqual({ bucket: 10, daysUntilExpiry: 10 })
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-06-25T12:00:00Z'))).toEqual({ bucket: 5, daysUntilExpiry: 5 })
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-06-29T12:00:00Z'))).toEqual({ bucket: 1, daysUntilExpiry: 1 })
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-06-30T12:00:00Z'))).toEqual({ bucket: 1, daysUntilExpiry: 0 })

    // Already expired on July 1 -> no pre-expiry dunning.
    expect(getCardExpiryDunningBucket(6, 2026, new Date('2026-07-01T00:00:00Z'))).toBeNull()
  })

  it('produces identical dedupe uniqIds for modern PaymentMethod and legacy Source cards', () => {
    const pmCard = extractCardFromPaymentMethod({
      id: 'pm_123',
      card: { exp_month: 6, exp_year: 2026, last4: '4242', brand: 'visa', fingerprint: 'fp_shared_card' },
    } as any)
    const legacyCard = extractCardFromLegacySource({
      id: 'card_123',
      exp_month: 6,
      exp_year: 2026,
      last4: '4242',
      brand: 'Visa',
      fingerprint: 'fp_shared_card',
    })

    expect(pmCard).not.toBeNull()
    expect(legacyCard).not.toBeNull()
    expect(buildCardExpiringUniqId(pmCard!, 30)).toBe('org:card_expiring:fp_shared_card:2026-06:d30')
    expect(buildCardExpiringUniqId(legacyCard!, 30)).toBe(buildCardExpiringUniqId(pmCard!, 30))

    // Also matches when fingerprint is absent via normalized brand + last4.
    const pmNoFp = { expMonth: 6, expYear: 2026, last4: '4242', brand: 'visa', fingerprint: null }
    const legacyNoFp = { expMonth: 6, expYear: 2026, last4: '4242', brand: 'Visa', fingerprint: null }
    expect(buildCardExpiringUniqId(pmNoFp, 10)).toBe('org:card_expiring:visa:4242:2026-06:d10')
    expect(buildCardExpiringUniqId(legacyNoFp, 10)).toBe(buildCardExpiringUniqId(pmNoFp, 10))
  })
})

describe('checkExpiringPaymentMethodForOrg & notifyExpiringCard', () => {
  it('sends deduped once-per-bucket org:card_expiring notification with strict delivery without extra Stripe calls when card is already expanded', async () => {
    const result = await checkExpiringPaymentMethodForOrg(
      makeContext(),
      'org-test-1',
      'cus_123',
      { expMonth: 6, expYear: 2026, last4: '4242', brand: 'visa', fingerprint: 'fp_1', paymentMethodId: 'pm_1' },
      new Date('2026-06-20T04:00:00Z'),
    )

    expect(result).toEqual({ status: 'notified', bucket: 10 })
    expect(mocks.customerRetrieve).not.toHaveBeenCalled()
    expect(mocks.sendEventToTracking).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        event: 'Credit Card Expiring',
        sentToBento: true,
        user_id: 'org-test-1',
        groups: { organization: 'org-test-1' },
        bento: expect.objectContaining({
          once: true,
          event: 'org:card_expiring',
          preferenceKey: 'credit_usage',
          audience: 'billing',
          uniqId: 'org:card_expiring:fp_1:2026-06:d10',
          data: expect.objectContaining({
            expiration_date: '06/2026',
            last4: '4242',
            brand: 'visa',
            days_until_expiry: 10,
            dunning_day: 10,
            billing_url: 'https://console.capgo.app/settings/organization/billing?oid=org-test-1&action=update_card',
          }),
        }),
      }),
      { background: false, strict: true },
    )
  })

  it('sends no card-expiry email to an Enterprise plan', async () => {
    const card = { expMonth: 6, expYear: 2026, last4: '4242', brand: 'visa', fingerprint: 'fp_1', paymentMethodId: 'pm_1' }
    const now = new Date('2026-06-20T04:00:00Z')
    expect(await checkExpiringPaymentMethodForOrg(makeContext(), 'org-ent', 'cus_ent', card, now, 'prod_enterprise'))
      .toEqual({ status: 'skipped', bucket: null })
    expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
    expect(await checkExpiringPaymentMethodForOrg(makeContext(), 'org-team', 'cus_team', card, now, 'prod_team'))
      .toEqual({ status: 'notified', bucket: 10 })
  })

  it('falls back to customer invoice_settings.default_payment_method when subscription card is confirmed absent', async () => {
    mocks.customerRetrieve.mockResolvedValue({
      id: 'cus_123',
      deleted: false,
      invoice_settings: {
        default_payment_method: {
          id: 'pm_default',
          card: { exp_month: 6, exp_year: 2026, last4: '1111', brand: 'mastercard', fingerprint: 'fp_mc' },
        },
      },
    })

    const result = await checkExpiringPaymentMethodForOrg(
      makeContext(),
      'org-test-2',
      'cus_123',
      null,
      new Date('2026-06-29T04:00:00Z'),
    )

    expect(result).toEqual({ status: 'notified', bucket: 1 })
    expect(mocks.customerRetrieve).toHaveBeenCalledWith('cus_123', { expand: ['invoice_settings.default_payment_method'] })
    expect(mocks.sendEventToTracking).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        bento: expect.objectContaining({
          uniqId: 'org:card_expiring:fp_mc:2026-06:d1',
        }),
      }),
      { background: false, strict: true },
    )
  })

  it('preserves strict tracking/Bento delivery failures instead of reporting notification succeeded', async () => {
    const bentoError = new Error('bento tracking returned false')
    mocks.sendEventToTracking.mockRejectedValueOnce(bentoError)

    await expect(notifyExpiringCard(
      makeContext(),
      'org-test-fail-direct',
      { expMonth: 6, expYear: 2026, last4: '4242', brand: 'visa', fingerprint: 'fp_d1' },
      { now: new Date('2026-06-30T12:00:00Z') },
    )).rejects.toThrow('bento tracking returned false')

    mocks.sendEventToTracking.mockRejectedValueOnce(bentoError)
    const result = await checkExpiringPaymentMethodForOrg(
      makeContext(),
      'org-test-fail',
      'cus_123',
      { expMonth: 6, expYear: 2026, last4: '4242', brand: 'visa', fingerprint: 'fp_d1', paymentMethodId: 'pm_d1' },
      new Date('2026-06-30T12:00:00Z'),
    )

    expect(result).toEqual({ status: 'failed', bucket: 1, error: bentoError })
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({
      message: 'checkExpiringPaymentMethodForOrg failed',
      orgId: 'org-test-fail',
      customerId: 'cus_123',
      bucket: 1,
      error: bentoError,
    }))
  })

  it('returns failed status when customer invoice default lookup fails', async () => {
    const stripeError = new Error('stripe timeout')
    mocks.customerRetrieve.mockRejectedValueOnce(stripeError)

    const result = await checkExpiringPaymentMethodForOrg(
      makeContext(),
      'org-test-stripe-fail',
      'cus_123',
      null,
      new Date('2026-06-30T12:00:00Z'),
    )

    expect(result).toEqual({ status: 'failed', bucket: null, error: stripeError })
    expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
  })

  it('skips notifications when card expires more than 30 days out', async () => {
    const bucket = await notifyExpiringCard(
      makeContext(),
      'org-test-3',
      { expMonth: 12, expYear: 2028, last4: '4242', brand: 'visa', fingerprint: 'fp_far' },
      { now: new Date('2026-06-20T04:00:00Z') },
    )
    expect(bucket).toBeNull()

    const checkResult = await checkExpiringPaymentMethodForOrg(
      makeContext(),
      'org-test-3',
      'cus_123',
      { expMonth: 12, expYear: 2028, last4: '4242', brand: 'visa', fingerprint: 'fp_far' },
      new Date('2026-06-20T04:00:00Z'),
    )
    expect(checkResult).toEqual({ status: 'skipped', bucket: null })
    expect(mocks.sendEventToTracking).not.toHaveBeenCalled()
  })
})
