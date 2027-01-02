import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: {},
  withRlsContext: (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run(mockPgClient(async (sql: string) => {
    if (sql.includes('pg_advisory'))
      return { rows: [{ pg_advisory_xact_lock: '' }] }
    if (sql.startsWith('SELECT 1'))
      return { rows: [{ ok: 1 }] }
    return { rows: [] }
  })),
}))

const mocks = vi.hoisted(() => ({
  findLatestOpenSubscriptionInvoice: vi.fn(),
  getActiveSubscriptionId: vi.fn(),
  lookupActiveSubscriptionId: vi.fn(),
  syncSubscriptionData: vi.fn(),
  syncBillingProfile: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/stripe.ts')>()
  return {
    ...actual,
    findLatestOpenSubscriptionInvoice: mocks.findLatestOpenSubscriptionInvoice,
    getActiveSubscriptionId: mocks.getActiveSubscriptionId,
    lookupActiveSubscriptionId: mocks.lookupActiveSubscriptionId,
    getStripe: vi.fn(),
    syncSubscriptionData: mocks.syncSubscriptionData,
    getSubscriptionInvoicePaymentIntent: actual.getSubscriptionInvoicePaymentIntent,
  }
})

vi.mock('../backend/functions/_backend/utils/stripe_billing_profile_sync.ts', () => ({ syncBillingProfile: mocks.syncBillingProfile }))

function mockActiveSubscription(subscriptionId: string | null, known = true) {
  mocks.getActiveSubscriptionId.mockResolvedValue(subscriptionId)
  mocks.lookupActiveSubscriptionId.mockResolvedValue({ subscriptionId, known })
}

const {
  payOpenInvoice,
  removeBackupCard,
  resumeSubscription,
  savePaymentMethodFromIntent,
  scheduleSubscriptionCancel,
} = await import('../backend/functions/_backend/utils/stripe_in_app.ts')

function createContext() {
  return { get: (key: string) => key === 'requestId' ? 'request-id' : undefined } as any
}

function createStripe() {
  return {
    customers: { retrieve: vi.fn(), update: vi.fn() },
    invoicePayments: { list: vi.fn().mockResolvedValue({ data: [] }) },
    invoices: { pay: vi.fn(), retrieve: vi.fn() },
    paymentIntents: { retrieve: vi.fn(), update: vi.fn() },
    paymentMethods: { attach: vi.fn(), detach: vi.fn(), list: vi.fn(), retrieve: vi.fn() },
    setupIntents: { retrieve: vi.fn() },
    subscriptions: { retrieve: vi.fn(), update: vi.fn() },
  }
}

function createBillingContext(stripe = createStripe(), publishableKey = 'pk_test_123') {
  return { customerId: 'cus_123', billingAccount: 'ee' as const, stripe: stripe as any, publishableKey }
}

beforeEach(() => {
  vi.resetAllMocks()
  mockActiveSubscription(null)
})

describe('scheduleSubscriptionCancel', () => {
  it('cancels at period end and stores the reason on the subscription', async () => {
    const stripe = createStripe()
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({
      status: 'active',
      cancel_at_period_end: true,
      cancel_at: 1_900_000_000,
      items: { data: [{ current_period_end: 1_900_000_000 }] },
    })

    const summary = await scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'missing_features', 'Need SSO')

    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_123', {
      cancel_at_period_end: true,
      metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
      cancellation_details: { feedback: 'missing_features', comment: 'Need SSO' },
    })
    expect(mocks.syncSubscriptionData).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'sub_123')
    expect(summary).toMatchObject({ cancelAtPeriodEnd: true, cancelAt: new Date(1_900_000_000_000).toISOString() })
  })

  it('refuses when there is no active subscription', async () => {
    mockActiveSubscription(null)
    await expect(scheduleSubscriptionCancel(createContext(), createBillingContext(), 'unused')).rejects.toThrow()
  })

  it('cancels nothing when the active subscription is not the expected one', async () => {
    const stripe = createStripe()
    mockActiveSubscription('sub_replacement')
    await expect(scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'unused', undefined, 'sub_offer')).rejects.toThrow('subscription changed')
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })

  it('cancels nothing when the subscription is replaced before the lock is held', async () => {
    const stripe = createStripe()
    mocks.getActiveSubscriptionId.mockResolvedValueOnce('sub_offer').mockResolvedValueOnce('sub_replacement')
    await expect(scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'unused', undefined, 'sub_offer')).rejects.toThrow('subscription changed')
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })
})

describe('resumeSubscription', () => {
  it.each([
    { periodEnd: true, date: 1_900_000_000, update: { cancel_at_period_end: false } },
    { periodEnd: false, date: 1_900_000_000, update: { cancel_at: '' } },
    { periodEnd: false, date: null, update: {} },
  ])('clears only the applicable cancellation field for periodEnd=$periodEnd date=$date', async ({ periodEnd, date, update }) => {
    const stripe = createStripe()
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({ status: 'active', cancel_at_period_end: periodEnd, cancel_at: date, items: { data: [] } })

    stripe.subscriptions.update.mockResolvedValue({ currency: 'usd' })
    await resumeSubscription(createContext(), createBillingContext(stripe))
    expect(stripe.customers.update).toHaveBeenCalledWith('cus_123', { metadata: { capgo_billing_currency: 'usd' } }, expect.anything())
    expect(mocks.syncBillingProfile).toHaveBeenCalled()

    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_123', {
      ...update,
      metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
      cancellation_details: { feedback: '', comment: '' },
    }, expect.anything())
  })
})

describe('savePaymentMethodFromIntent', () => {
  it('rejects a SetupIntent that belongs to another customer', async () => {
    const stripe = createStripe()
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_other', status: 'succeeded', payment_method: 'pm_1' })

    await expect(savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123')).rejects.toThrow()
    expect(stripe.customers.update).not.toHaveBeenCalled()
  })

  it('rejects ids that are not Stripe intents', async () => {
    await expect(savePaymentMethodFromIntent(createContext(), createBillingContext(), 'pm_123')).rejects.toThrow()
  })

  it('sets the card as customer and subscription default', async () => {
    const stripe = createStripe()
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_1' })
    stripe.paymentMethods.retrieve.mockResolvedValue({ id: 'pm_1', customer: 'cus_123', card: { brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2030 } })
    mockActiveSubscription('sub_123')

    const card = await savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123')

    expect(stripe.paymentMethods.attach).not.toHaveBeenCalled()
    expect(stripe.customers.update).toHaveBeenCalledWith('cus_123', { invoice_settings: { default_payment_method: 'pm_1' } })
    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_123', { default_payment_method: 'pm_1' })
    expect(card).toEqual({ id: 'pm_1', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 })
  })
})

function card(id: string, fingerprint: string, expYear = 2099) {
  return { id, customer: 'cus_123', card: { brand: 'visa', last4: id.slice(-4), exp_month: 4, exp_year: expYear, fingerprint } }
}

function mockSavedCards(stripe: ReturnType<typeof createStripe>, defaultCard: unknown, cards: unknown[]) {
  stripe.customers.retrieve.mockResolvedValue({ invoice_settings: { default_payment_method: defaultCard } })
  stripe.paymentMethods.list.mockResolvedValue({ data: cards })
}

describe('backup card', () => {
  it('refuses to remove the default card', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])

    await expect(removeBackupCard(createContext(), createBillingContext(stripe), 'pm_main')).rejects.toThrow()
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalled()
  })
})

describe('payOpenInvoice', () => {
  it('reports processing without charging when the invoice PaymentIntent is already processing', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_123', status: 'processing', client_secret: 'pi_123_secret' })

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toEqual({
      status: 'processing',
      message: 'This invoice payment is already processing and should settle shortly. Refresh in a few minutes.',
    })
    expect(stripe.invoices.pay).not.toHaveBeenCalled()
  })

  it('reports paid when the saved card succeeds', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.pay.mockResolvedValue({ status: 'paid' })

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toEqual({ status: 'paid' })
  })

  it('returns the PaymentIntent secret when 3DS is required', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.pay.mockRejectedValue(Object.assign(new Error('requires action'), { code: 'invoice_payment_intent_requires_action' }))
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_123', status: 'requires_action', client_secret: 'pi_123_secret' })

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toEqual({
      status: 'requires_action',
      clientSecret: 'pi_123_secret',
      publishableKey: 'pk_test_123',
    })
  })

  it('falls back to the backup card when the default is declined', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.retrieve.mockResolvedValue({ id: 'in_123', status: 'open' })
    stripe.invoices.pay
      .mockRejectedValueOnce(Object.assign(new Error('Your card was declined.'), {
        type: 'StripeCardError',
        code: 'card_declined',
        charge: 'ch_1',
        payment_method: 'pm_main',
      }))
      .mockResolvedValueOnce({ status: 'paid' })

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toEqual({ status: 'paid' })
    expect(stripe.invoices.pay).toHaveBeenCalledTimes(2)
    expect(stripe.invoices.pay).toHaveBeenNthCalledWith(1, 'in_123')
    expect(stripe.invoices.pay).toHaveBeenNthCalledWith(2, 'in_123', { payment_method: 'pm_back', off_session: true }, { idempotencyKey: 'capgo-backup-in_123-ch_1' })
  })

  it('does not charge the backup when the default failed for a non-card reason', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.pay.mockRejectedValueOnce(Object.assign(new Error('Too many requests'), { type: 'StripeRateLimitError', code: 'rate_limit' }))

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toMatchObject({ status: 'requires_payment_method' })
    expect(stripe.invoices.pay).toHaveBeenCalledTimes(1)
  })

  it('asks for a new card when the saved card is declined', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main])
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.retrieve.mockResolvedValue({ id: 'in_123', status: 'open' })
    stripe.invoices.pay.mockRejectedValue(Object.assign(new Error('Your card was declined.'), { type: 'StripeCardError', code: 'card_declined' }))

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toEqual({
      status: 'requires_payment_method',
      message: 'Your card was declined.',
    })
  })
})

describe('schedule-managed subscription cancel and resume', () => {
  it('updates a non-currency active schedule atomically to cancel at period end without releasing it', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const phaseStart = periodEnd - 30 * 86400
    const schedule = {
      id: 'sub_sched_example',
      status: 'active',
      end_behavior: 'release',
      metadata: {},
      current_phase: { start_date: phaseStart, end_date: periodEnd },
      phases: [
        {
          start_date: phaseStart,
          end_date: periodEnd,
          currency: 'usd',
          discounts: [{ discount: 'di_active', coupon: null, promotion_code: null }],
          metadata: { capgo_currency_transition: 'eur', capgo_currency_transition_end: String(periodEnd) },
          items: [{ price: 'price_pro', quantity: 1, discounts: [] }],
        },
        { start_date: periodEnd, end_date: periodEnd + 30 * 86400, currency: 'usd', items: [{ price: 'price_starter', quantity: 1, discounts: [] }] },
      ],
    }
    let cancelAt: number | null = null
    const stripe = {
      ...createStripe(),
      subscriptionSchedules: {
        retrieve: vi.fn(async () => schedule),
        release: vi.fn(),
        update: vi.fn(async (_id, params) => {
          Object.assign(schedule, params)
          if (params.end_behavior === 'cancel')
            cancelAt = params.phases[0].end_date
          return schedule
        }),
      },
    }
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockImplementation(async () => ({
      id: 'sub_123',
      status: 'active',
      currency: 'usd',
      schedule: 'sub_sched_example',
      cancel_at_period_end: false,
      cancel_at: cancelAt,
      metadata: { capgo_currency_transition: 'eur', capgo_currency_transition_end: String(periodEnd) },
      discounts: [{ id: 'di_active' }],
      items: { data: [{ price: { id: 'price_pro' }, quantity: 1, current_period_end: periodEnd, discounts: [] }] },
    }))
    stripe.subscriptions.update.mockImplementation(async (_id, params) => {
      if (params.cancel_at_period_end)
        throw Object.assign(new Error('The subscription is managed by the subscription schedule `sub_sched_example`, and updating any cancelation behavior directly is not allowed. Please update the schedule instead.'), { type: 'StripeInvalidRequestError' })
      return { id: 'sub_123', status: 'active', currency: 'usd', ...params }
    })

    const summary = await scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'too_expensive', 'Moving off plan')

    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled()
    expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_example', expect.objectContaining({
      end_behavior: 'cancel',
      proration_behavior: 'none',
      phases: [expect.objectContaining({
        start_date: phaseStart,
        end_date: periodEnd,
        currency: 'usd',
        metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
        discounts: [{ discount: 'di_active' }],
        items: [{ price: 'price_pro', quantity: 1 }],
      })],
    }), expect.anything())
    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_123', {
      metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
      cancellation_details: { feedback: 'too_expensive', comment: 'Moving off plan' },
    })
    expect(mocks.syncSubscriptionData).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'sub_123')
    expect(summary).toMatchObject({ cancelAt: new Date(periodEnd * 1000).toISOString() })
  })

  it('resumes a non-currency active schedule by updating end_behavior without dropping future phases', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const schedule = { id: 'sub_sched_example', status: 'active', end_behavior: 'cancel', metadata: {} }
    const stripe = {
      ...createStripe(),
      subscriptionSchedules: {
        retrieve: vi.fn(async () => schedule),
        update: vi.fn(async (_id, params) => Object.assign(schedule, params)),
        release: vi.fn(),
      },
    }
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      currency: 'usd',
      schedule: 'sub_sched_example',
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: {},
      discounts: [],
      items: { data: [{ price: { id: 'price_example' }, current_period_end: periodEnd, discounts: [] }] },
    })
    stripe.subscriptions.update
      .mockRejectedValueOnce(Object.assign(
        new Error('The subscription is managed by the subscription schedule `sub_sched_example`, and updating any cancelation behavior directly is not allowed. Please update the schedule instead.'),
        { type: 'StripeInvalidRequestError' },
      ))
      .mockResolvedValueOnce({ id: 'sub_123', status: 'active', currency: 'usd' })

    const summary = await resumeSubscription(createContext(), createBillingContext(stripe))

    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled()
    expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_example', { end_behavior: 'release' }, expect.anything())
    expect(stripe.subscriptions.update).toHaveBeenNthCalledWith(1, 'sub_123', {
      metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
      cancellation_details: { feedback: '', comment: '' },
    }, expect.anything())
    expect(stripe.subscriptions.update).toHaveBeenNthCalledWith(2, 'sub_123', {
      metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
    }, expect.anything())
    expect(stripe.customers.update).toHaveBeenCalledWith('cus_123', { metadata: { capgo_billing_currency: 'usd' } }, expect.anything())
    expect(summary).toMatchObject({ status: 'active', cancelAt: null })
  })
})
