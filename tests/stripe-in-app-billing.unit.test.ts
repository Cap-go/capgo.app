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

async function expectSubscriptionLookupUnknown(promise: Promise<unknown>) {
  await expect(promise).rejects.toMatchObject({
    message: 'Subscription payment method is temporarily unknown',
    cause: { error: 'subscription_lookup_unknown' },
  })
}

const {
  createCardSetupIntent,
  getSubscriptionSummary,
  getSavedCards,
  parseCancelComment,
  parseCancelFeedback,
  parsePaymentMethodRole,
  payInvoiceWithBackupCard,
  getOpenInvoicePaymentSecret,
  getOpenInvoiceSummary,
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

describe('cancel reason parsing', () => {
  it('accepts Stripe feedback values only', () => {
    expect(parseCancelFeedback('too_expensive')).toBe('too_expensive')
    expect(() => parseCancelFeedback('because')).toThrow()
    expect(() => parseCancelFeedback(undefined)).toThrow()
  })

  it('trims and caps the optional comment', () => {
    expect(parseCancelComment('  ')).toBeUndefined()
    expect(parseCancelComment(undefined)).toBeUndefined()
    expect(parseCancelComment(' Too pricey ')).toBe('Too pricey')
    expect(parseCancelComment('x'.repeat(2000))).toHaveLength(1000)
    expect(() => parseCancelComment(42)).toThrow()
  })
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

describe('without a publishable key', () => {
  it('refuses to start a card form', async () => {
    await expect(createCardSetupIntent(createBillingContext(createStripe(), ''))).rejects.toThrow()
  })

  it('asks for another card instead of an unrunnable 3DS step', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.pay.mockRejectedValue(Object.assign(new Error('requires action'), { code: 'invoice_payment_intent_requires_action' }))
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_123', status: 'requires_action', client_secret: 'pi_123_secret' })

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe, ''))).resolves.toMatchObject({ status: 'requires_payment_method' })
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
  it('picks the newest valid card that is not the default', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [card('pm_same', 'fp_main'), card('pm_expired', 'fp_old', 2020), main, card('pm_back', 'fp_back'), card('pm_older', 'fp_older')])

    const cards = await getSavedCards(createContext(), createBillingContext(stripe))

    expect(cards.card?.id).toBe('pm_main')
    expect(cards.backupCard?.id).toBe('pm_back')
  })

  it('shows the newest current attached card when no primary was selected', async () => {
    const stripe = createStripe()
    mockSavedCards(stripe, null, [card('pm_expired', 'fp_old', 2020), card('pm_current', 'fp_current')])
    const cards = await getSavedCards(createContext(), createBillingContext(stripe))
    expect(cards.card?.id).toBe('pm_current')
    expect(cards.backupCard).toBeNull()
  })

  it('uses the subscription card as primary when the customer has no default', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, null, [card('pm_new', 'fp_new'), main])
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({ default_payment_method: main })

    const cards = await getSavedCards(createContext(), createBillingContext(stripe))

    expect(cards.card?.id).toBe('pm_main')
    expect(cards.backupCard?.id).toBe('pm_new')
  })

  it('pins the current primary when a backup is added without a customer default', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    // The new backup is already attached and listed first.
    mockSavedCards(stripe, null, [card('pm_back', 'fp_back'), main])
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_back' })
    stripe.paymentMethods.retrieve.mockResolvedValue(card('pm_back', 'fp_back'))

    await savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123', 'backup')

    expect(stripe.customers.update).toHaveBeenCalledWith('cus_123', { invoice_settings: { default_payment_method: 'pm_main' } })
  })

  it('makes the card primary when there is nothing to back up', async () => {
    const stripe = createStripe()
    mockSavedCards(stripe, null, [card('pm_back', 'fp_back')])
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_back' })
    stripe.paymentMethods.retrieve.mockResolvedValue(card('pm_back', 'fp_back'))

    await savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123', 'backup')

    expect(stripe.customers.update).toHaveBeenCalledWith('cus_123', { invoice_settings: { default_payment_method: 'pm_back' } })
  })

  it('saves a backup card without changing the default', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [card('pm_back', 'fp_back'), main])
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_back' })
    stripe.paymentMethods.retrieve.mockResolvedValue(card('pm_back', 'fp_back'))

    const saved = await savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123', 'backup')

    expect(saved?.id).toBe('pm_back')
    expect(stripe.customers.update).not.toHaveBeenCalled()
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })

  it('retires the previous backup when a new one is saved', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [card('pm_new', 'fp_new'), main, card('pm_old', 'fp_old')])
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_new' })
    stripe.paymentMethods.retrieve.mockResolvedValue(card('pm_new', 'fp_new'))

    await savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123', 'backup')

    expect(stripe.paymentMethods.detach).toHaveBeenCalledTimes(1)
    expect(stripe.paymentMethods.detach).toHaveBeenCalledWith('pm_old')
  })

  it('rejects the main card as its own backup', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [card('pm_dup', 'fp_main'), main])
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_dup' })
    stripe.paymentMethods.retrieve.mockResolvedValue(card('pm_dup', 'fp_main'))

    await expect(savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123', 'backup')).rejects.toThrow()
    expect(stripe.paymentMethods.detach).toHaveBeenCalledWith('pm_dup')
  })

  it('removing the backup does not revive an older card', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [card('pm_back', 'fp_back'), main, card('pm_old', 'fp_old')])

    await removeBackupCard(createContext(), createBillingContext(stripe), 'pm_back')

    expect(stripe.paymentMethods.detach).toHaveBeenCalledWith('pm_back')
    expect(stripe.paymentMethods.detach).toHaveBeenCalledWith('pm_old')
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalledWith('pm_main')
  })

  it('never detaches the customer default when the subscription uses another card', async () => {
    const stripe = createStripe()
    const subscriptionCard = card('pm_sub', 'fp_sub')
    const customerDefault = card('pm_cust', 'fp_cust')
    mockSavedCards(stripe, customerDefault, [card('pm_back', 'fp_back'), customerDefault, subscriptionCard])
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({ default_payment_method: subscriptionCard })

    await removeBackupCard(createContext(), createBillingContext(stripe), 'pm_back')

    expect(stripe.paymentMethods.detach).toHaveBeenCalledTimes(1)
    expect(stripe.paymentMethods.detach).toHaveBeenCalledWith('pm_back')
  })

  it('does not treat the customer default as a removable backup', async () => {
    const stripe = createStripe()
    const subscriptionCard = card('pm_sub', 'fp_sub')
    const customerDefault = card('pm_cust', 'fp_cust')
    mockSavedCards(stripe, customerDefault, [customerDefault, subscriptionCard])
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({ default_payment_method: subscriptionCard })

    const cards = await getSavedCards(createContext(), createBillingContext(stripe))
    expect(cards.card?.id).toBe('pm_sub')
    expect(cards.backupCard).toBeNull()
    await expect(removeBackupCard(createContext(), createBillingContext(stripe), 'pm_cust')).rejects.toThrow()
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalled()
  })

  it('prefers a spare card over the customer default as backup', async () => {
    const stripe = createStripe()
    const subscriptionCard = card('pm_sub', 'fp_sub')
    const customerDefault = card('pm_cust', 'fp_cust')
    mockSavedCards(stripe, customerDefault, [card('pm_back', 'fp_back'), customerDefault, subscriptionCard])
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({ default_payment_method: subscriptionCard })

    const cards = await getSavedCards(createContext(), createBillingContext(stripe))
    expect(cards.card?.id).toBe('pm_sub')
    expect(cards.backupCard?.id).toBe('pm_back')
  })

  it('only accepts known roles', () => {
    expect(parsePaymentMethodRole(undefined)).toBe('default')
    expect(parsePaymentMethodRole('backup')).toBe('backup')
    expect(() => parsePaymentMethodRole('primary')).toThrow()
  })

  it('refuses to remove the default card', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])

    await expect(removeBackupCard(createContext(), createBillingContext(stripe), 'pm_main')).rejects.toThrow()
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalled()
  })

  it('does not retry the backup card that just failed', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])

    await expect(payInvoiceWithBackupCard(createContext(), stripe as any, 'cus_123', 'in_123', { chargeId: 'ch_back', paymentMethodId: 'pm_back' })).resolves.toBe('failed_card_is_backup')
    expect(stripe.invoices.pay).not.toHaveBeenCalled()
  })

  it('scopes the backup charge to the failed charge', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    stripe.invoices.pay.mockResolvedValue({ status: 'paid' })

    await expect(payInvoiceWithBackupCard(createContext(), stripe as any, 'cus_123', 'in_123', { chargeId: 'ch_1', paymentMethodId: 'pm_main' })).resolves.toBe('paid')
    expect(stripe.invoices.pay).toHaveBeenCalledWith('in_123', { payment_method: 'pm_back', off_session: true }, { idempotencyKey: 'capgo-backup-in_123-ch_1' })
  })

  it('reports a backup decline and rethrows other Stripe errors', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    stripe.invoices.pay.mockRejectedValueOnce(Object.assign(new Error('declined'), { type: 'StripeCardError', code: 'card_declined' }))
    await expect(payInvoiceWithBackupCard(createContext(), stripe as any, 'cus_123', 'in_123')).resolves.toBe('declined')

    stripe.invoices.pay.mockRejectedValueOnce(Object.assign(new Error('timeout'), { type: 'StripeConnectionError' }))
    await expect(payInvoiceWithBackupCard(createContext(), stripe as any, 'cus_123', 'in_123')).rejects.toThrow('timeout')
  })

  it('hides the backup and refuses removal when the subscription lookup fails', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [card('pm_back', 'fp_back'), main, card('pm_old', 'fp_old')])
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockRejectedValue(new Error('stripe down'))

    const cards = await getSavedCards(createContext(), createBillingContext(stripe))
    expect(cards.card?.id).toBe('pm_main')
    expect(cards.backupCard).toBeNull()

    await expectSubscriptionLookupUnknown(removeBackupCard(createContext(), createBillingContext(stripe), 'pm_back'))
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalled()
  })

  it('refuses backup saves when the subscription lookup is unknown', async () => {
    const stripe = createStripe()
    // No customer default: a guessed first card must not be pinned while lookup is unknown.
    stripe.customers.retrieve.mockResolvedValue({ invoice_settings: { default_payment_method: null } })
    stripe.paymentMethods.list.mockResolvedValue({ data: [card('pm_guess', 'fp_guess'), card('pm_sub', 'fp_sub')] })
    mockActiveSubscription(null, false)
    stripe.setupIntents.retrieve.mockResolvedValue({ customer: 'cus_123', status: 'succeeded', payment_method: 'pm_new' })
    stripe.paymentMethods.retrieve.mockResolvedValue({ ...card('pm_new', 'fp_new'), customer: null })

    await expectSubscriptionLookupUnknown(savePaymentMethodFromIntent(createContext(), createBillingContext(stripe), 'seti_123', 'backup'))
    expect(stripe.paymentMethods.attach).not.toHaveBeenCalled()
    expect(stripe.customers.update).not.toHaveBeenCalled()
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalled()
  })

  it('refuses to remove a card that could be the subscription default while lookup is unknown', async () => {
    const stripe = createStripe()
    const customerDefault = card('pm_cust', 'fp_cust')
    mockSavedCards(stripe, customerDefault, [card('pm_sub', 'fp_sub'), customerDefault])
    mockActiveSubscription(null, false)

    const cards = await getSavedCards(createContext(), createBillingContext(stripe))
    expect(cards.backupCard).toBeNull()
    await expectSubscriptionLookupUnknown(removeBackupCard(createContext(), createBillingContext(stripe), 'pm_sub'))
    expect(stripe.paymentMethods.detach).not.toHaveBeenCalled()
  })

  it('throws when charging the backup while the subscription lookup is unknown', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    mockActiveSubscription(null, false)

    await expectSubscriptionLookupUnknown(payInvoiceWithBackupCard(createContext(), stripe as any, 'cus_123', 'in_123', { chargeId: 'ch_1' }))
    expect(stripe.invoices.pay).not.toHaveBeenCalled()
  })
})

describe('getOpenInvoicePaymentSecret', () => {
  it('throws when the invoice PaymentIntent is processing', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_123',
      status: 'processing',
      client_secret: 'pi_123_secret',
      setup_future_usage: null,
    })

    await expect(getOpenInvoicePaymentSecret(createContext(), createBillingContext(stripe))).rejects.toMatchObject({
      message: 'This invoice payment is already processing and should settle shortly. Refresh in a few minutes.',
      cause: { error: 'invoice_payment_processing' },
    })
    expect(stripe.paymentIntents.update).not.toHaveBeenCalled()
  })

  it('sets setup_future_usage when the PaymentIntent requires a payment method', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_123',
      status: 'requires_payment_method',
      client_secret: 'pi_123_secret',
      setup_future_usage: null,
    })
    stripe.paymentIntents.update.mockResolvedValue({
      id: 'pi_123',
      status: 'requires_payment_method',
      client_secret: 'pi_123_secret',
      setup_future_usage: 'off_session',
    })

    await expect(getOpenInvoicePaymentSecret(createContext(), createBillingContext(stripe))).resolves.toEqual({
      clientSecret: 'pi_123_secret',
      publishableKey: 'pk_test_123',
    })
    expect(stripe.paymentIntents.update).toHaveBeenCalledWith('pi_123', { setup_future_usage: 'off_session' })
  })

  it.each([
    { status: 'succeeded', error: 'invoice_payment_succeeded' },
    { status: 'canceled', error: 'invoice_payment_canceled' },
    { status: 'requires_capture', error: 'invoice_payment_requires_capture' },
  ] as const)('returns %s without updating setup_future_usage', async ({ status, error }) => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_123',
      status,
      client_secret: 'pi_123_secret',
      setup_future_usage: null,
    })

    await expect(getOpenInvoicePaymentSecret(createContext(), createBillingContext(stripe))).rejects.toMatchObject({
      cause: { error },
    })
    expect(stripe.paymentIntents.update).not.toHaveBeenCalled()
  })

  it('does not update setup_future_usage when it is already off_session', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({
      id: 'pi_123',
      status: 'requires_payment_method',
      client_secret: 'pi_123_secret',
      setup_future_usage: 'off_session',
    })

    await expect(getOpenInvoicePaymentSecret(createContext(), createBillingContext(stripe))).resolves.toEqual({
      clientSecret: 'pi_123_secret',
      publishableKey: 'pk_test_123',
    })
    expect(stripe.paymentIntents.update).not.toHaveBeenCalled()
  })
})

describe('getOpenInvoiceSummary', () => {
  it('flags paymentProcessing when the PaymentIntent is processing', async () => {
    const stripe = createStripe()
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({
      id: 'in_123',
      amount_remaining: 9900,
      amount_due: 9900,
      currency: 'usd',
    })
    stripe.invoicePayments.list.mockResolvedValue({ data: [{ status: 'open', payment: { payment_intent: 'pi_123' } }] })
    stripe.paymentIntents.retrieve.mockResolvedValue({ id: 'pi_123', status: 'processing' })

    await expect(getOpenInvoiceSummary(createContext(), createBillingContext(stripe))).resolves.toEqual({
      id: 'in_123',
      amountDue: 9900,
      currency: 'usd',
      paymentProcessing: true,
    })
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

  it('does not retry Pay now when the declined card is already the backup', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.retrieve.mockResolvedValue({ id: 'in_123', status: 'open' })
    stripe.invoices.pay.mockRejectedValueOnce(Object.assign(new Error('Your card was declined.'), {
      type: 'StripeCardError',
      code: 'card_declined',
      charge: 'ch_back',
      payment_method: 'pm_back',
    }))

    await expect(payOpenInvoice(createContext(), createBillingContext(stripe))).resolves.toMatchObject({ status: 'requires_payment_method' })
    expect(stripe.invoices.pay).toHaveBeenCalledTimes(1)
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

  it('surfaces a temporary subscription lookup failure from Pay now backup fallback', async () => {
    const stripe = createStripe()
    const main = card('pm_main', 'fp_main')
    mockSavedCards(stripe, main, [main, card('pm_back', 'fp_back')])
    mockActiveSubscription(null, false)
    mocks.findLatestOpenSubscriptionInvoice.mockResolvedValue({ id: 'in_123' })
    stripe.invoices.retrieve.mockResolvedValue({ id: 'in_123', status: 'open' })
    stripe.invoices.pay.mockRejectedValueOnce(Object.assign(new Error('Your card was declined.'), {
      type: 'StripeCardError',
      code: 'card_declined',
      charge: 'ch_1',
      payment_method: 'pm_main',
    }))

    await expectSubscriptionLookupUnknown(payOpenInvoice(createContext(), createBillingContext(stripe)))
    expect(stripe.invoices.pay).toHaveBeenCalledTimes(1)
  })
})

it.each([
  { cancel: false, laterWriteFails: false },
  { cancel: true, laterWriteFails: false },
  { cancel: false, laterWriteFails: true },
  { cancel: true, laterWriteFails: true },
])('clears replacement intent in every schedule phase on cancel/resume, even if a later write fails: %j', async ({ cancel, laterWriteFails }) => {
  const stripe = { ...createStripe(), subscriptionSchedules: { retrieve: vi.fn(), update: vi.fn() } }
  mockActiveSubscription('sub_123')
  const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
  const discountEnd = periodEnd - 15 * 86400
  stripe.subscriptions.retrieve.mockResolvedValue({
    id: 'sub_123', status: 'active', currency: 'eur', schedule: 'sched_owned', cancel_at_period_end: false, cancel_at: null,
    metadata: { capgo_currency_transition: 'usd', capgo_currency_transition_end: String(periodEnd), capgo_currency_replaces: 'sub_previous' },
    discounts: [{ id: 'di_example', end: discountEnd, source: { coupon: { metadata: {} } } }],
    items: { data: [{ price: { id: 'price_example' }, current_period_end: periodEnd }] },
  })
  const schedule = {
    id: 'sched_owned', status: 'active', subscription: 'sub_123', end_behavior: 'cancel',
    metadata: { capgo_currency_replaces: 'sub_previous' }, current_phase: { start_date: periodEnd - 30 * 86400 },
    phases: [{ end_date: discountEnd }, { end_date: periodEnd }],
  }
  stripe.subscriptionSchedules.retrieve.mockResolvedValue(schedule)
  stripe.subscriptionSchedules.update.mockImplementation(async (_id, params) => {
    const subscription = await stripe.subscriptions.retrieve()
    Object.assign(subscription.metadata, params.phases[0].metadata)
    return Object.assign(schedule, params)
  })
  stripe.subscriptions.update.mockImplementation(async (_id, params) => {
    if (laterWriteFails)
      throw new Error('feedback write unavailable')
    const subscription = await stripe.subscriptions.retrieve()
    return Object.assign(subscription, params)
  })
  expect(await getSubscriptionSummary(createContext(), createBillingContext(stripe))).toMatchObject({
    cancelAt: new Date(periodEnd * 1000).toISOString(), pendingCurrency: 'usd',
  })
  const change = cancel
    ? scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'too_expensive')
    : resumeSubscription(createContext(), createBillingContext(stripe))
  const expectedCancelAt = cancel ? new Date(periodEnd * 1000).toISOString() : null
  if (laterWriteFails)
    await expect(change).rejects.toThrow('feedback write unavailable')
  else
    expect(await change).toMatchObject({ cancelAt: expectedCancelAt })
  expect(await getSubscriptionSummary(createContext(), createBillingContext(stripe))).toMatchObject({ cancelAt: expectedCancelAt })
  expect(await getSubscriptionSummary(createContext(), createBillingContext(stripe))).not.toHaveProperty('pendingCurrency')
  const phases = stripe.subscriptionSchedules.update.mock.calls[0][1].phases
  expect(phases).toHaveLength(2)
  for (const phase of phases)
    expect(phase.metadata).toMatchObject({ capgo_currency_transition: '', capgo_currency_transition_end: '', capgo_currency_replaces: 'sub_previous' })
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

  it('uses the schedule active phase prices and dates when Stripe advances phases between reads', async () => {
    const phase0End = Math.floor(Date.now() / 1000) - 5
    const phase0Start = phase0End - 30 * 86400
    const phase1End = phase0End + 30 * 86400
    const schedule = {
      id: 'sub_sched_example',
      status: 'active',
      end_behavior: 'release',
      metadata: {},
      current_phase: { start_date: phase0End, end_date: phase1End },
      phases: [
        { start_date: phase0Start, end_date: phase0End, currency: 'usd', discounts: [], items: [{ price: 'price_pro', quantity: 1, discounts: [] }] },
        { start_date: phase0End, end_date: phase1End, currency: 'usd', discounts: [], items: [{ price: 'price_starter', quantity: 1, discounts: [] }] },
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
          cancelAt = params.phases[0].end_date
          return schedule
        }),
      },
    }
    mockActiveSubscription('sub_123')
    // Earlier subscription reads still reflect phase 0 (price_pro), while schedule has advanced to phase 1 (price_starter).
    let retrieveCount = 0
    stripe.subscriptions.retrieve.mockImplementation(async () => {
      retrieveCount += 1
      const transitioned = retrieveCount >= 4
      return {
        id: 'sub_123',
        status: 'active',
        currency: 'usd',
        schedule: 'sub_sched_example',
        cancel_at_period_end: false,
        cancel_at: cancelAt,
        metadata: {},
        discounts: [],
        items: { data: [{ price: { id: transitioned ? 'price_starter' : 'price_pro' }, quantity: 1, current_period_end: transitioned ? phase1End : phase0End, discounts: [] }] },
      }
    })
    stripe.subscriptions.update.mockResolvedValue({ id: 'sub_123', status: 'active', currency: 'usd' })

    const summary = await scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'too_expensive')

    expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_example', expect.objectContaining({
      end_behavior: 'cancel',
      phases: [expect.objectContaining({
        start_date: phase0End,
        end_date: phase1End,
        items: [{ price: 'price_starter', quantity: 1 }],
      })],
    }), expect.anything())
    expect(summary).toMatchObject({ cancelAt: new Date(phase1End * 1000).toISOString() })
  })

  it('preserves intermediate phases through the billing period end when canceling a non-currency schedule', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const phaseStart = periodEnd - 30 * 86400
    const discountEnd = periodEnd - 15 * 86400
    const schedule = {
      id: 'sub_sched_discount',
      status: 'active',
      subscription: 'sub_123',
      end_behavior: 'release',
      metadata: {},
      current_phase: { start_date: phaseStart, end_date: discountEnd },
      phases: [
        {
          start_date: phaseStart,
          end_date: discountEnd,
          currency: 'usd',
          discounts: [{ discount: 'di_promo', coupon: null, promotion_code: null }],
          items: [{ price: 'price_pro', quantity: 1, discounts: [] }],
        },
        {
          start_date: discountEnd,
          end_date: periodEnd + 30 * 86400,
          currency: 'usd',
          billing_cycle_anchor: 'phase_start',
          proration_behavior: 'create_prorations',
          discounts: [],
          add_invoice_items: [{
            price: 'price_setup_fee',
            quantity: 2,
            discountable: false,
            discounts: [{ coupon: 'coupon_fee', discount: null, promotion_code: null }],
            tax_rates: [{ id: 'txr_vat' }],
            metadata: { kind: 'onboarding' },
            period: { start: { type: 'phase_start', timestamp: null }, end: { type: 'phase_end', timestamp: null } },
          }],
          items: [{ price: 'price_pro', quantity: 1, discounts: [] }],
        },
        {
          start_date: periodEnd + 30 * 86400,
          end_date: periodEnd + 60 * 86400,
          currency: 'usd',
          discounts: [],
          items: [{ price: 'price_starter', quantity: 1, discounts: [] }],
        },
      ],
    }
    const stripe = {
      ...createStripe(),
      subscriptionSchedules: {
        retrieve: vi.fn(async () => schedule),
        release: vi.fn(),
        update: vi.fn(async (_id, params) => Object.assign(schedule, params)),
      },
    }
    mockActiveSubscription('sub_123')
    // Stripe does not mirror subscription.cancel_at while an earlier phase is still active.
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      currency: 'usd',
      schedule: 'sub_sched_discount',
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: {},
      discounts: [{ id: 'di_promo' }],
      items: { data: [{ price: { id: 'price_pro' }, quantity: 1, current_period_end: periodEnd, discounts: [] }] },
    })
    stripe.subscriptions.update.mockResolvedValue({ id: 'sub_123', status: 'active', currency: 'usd' })

    const summary = await scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'too_expensive')

    expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_discount', expect.objectContaining({
      end_behavior: 'cancel',
      proration_behavior: 'none',
      phases: [
        expect.objectContaining({
          start_date: phaseStart,
          end_date: discountEnd,
          billing_cycle_anchor: 'automatic',
          proration_behavior: 'none',
          discounts: [{ discount: 'di_promo' }],
          items: [{ price: 'price_pro', quantity: 1 }],
        }),
        expect.objectContaining({
          end_date: periodEnd,
          billing_cycle_anchor: 'phase_start',
          proration_behavior: 'create_prorations',
          discounts: [],
          add_invoice_items: [{
            price: 'price_setup_fee',
            quantity: 2,
            discountable: false,
            discounts: [{ coupon: 'coupon_fee' }],
            tax_rates: ['txr_vat'],
            metadata: { kind: 'onboarding' },
            period: { start: { type: 'phase_start' }, end: { type: 'phase_end' } },
          }],
          items: [{ price: 'price_pro', quantity: 1 }],
        }),
      ],
    }), expect.anything())
    expect(stripe.subscriptionSchedules.update.mock.calls[0][1].phases[1]).not.toHaveProperty('start_date')
    expect(summary).toMatchObject({ cancelAt: new Date(periodEnd * 1000).toISOString() })
    // Summary retrieves the schedule only once (not twice across separate cancelAt helpers).
    stripe.subscriptionSchedules.retrieve.mockClear()
    expect(await getSubscriptionSummary(createContext(), createBillingContext(stripe))).toMatchObject({ cancelAt: new Date(periodEnd * 1000).toISOString() })
    expect(stripe.subscriptionSchedules.retrieve).toHaveBeenCalledTimes(1)
  })

  it('keeps cancellation committed on the schedule if the subsequent feedback write fails', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const phaseStart = periodEnd - 30 * 86400
    const schedule = {
      id: 'sub_sched_example',
      status: 'active',
      end_behavior: 'release',
      metadata: {},
      current_phase: { start_date: phaseStart, end_date: periodEnd },
      phases: [
        { start_date: phaseStart, end_date: periodEnd, currency: 'usd', discounts: [], items: [{ price: 'price_pro', quantity: 1, discounts: [] }] },
        { start_date: periodEnd, end_date: periodEnd + 30 * 86400, currency: 'usd', discounts: [], items: [{ price: 'price_starter', quantity: 1, discounts: [] }] },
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
      metadata: {},
      discounts: [],
      items: { data: [{ price: { id: 'price_pro' }, quantity: 1, current_period_end: periodEnd, discounts: [] }] },
    }))
    stripe.subscriptions.update.mockRejectedValue(new Error('feedback write unavailable'))

    await expect(scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'too_expensive')).rejects.toThrow('feedback write unavailable')

    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled()
    expect(schedule.end_behavior).toBe('cancel')
    expect(schedule.phases).toHaveLength(1)
    expect(await getSubscriptionSummary(createContext(), createBillingContext(stripe))).toMatchObject({
      cancelAt: new Date(periodEnd * 1000).toISOString(),
    })
  })

  it('continues canceling when the schedule was released concurrently before update', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const phaseStart = periodEnd - 30 * 86400
    let released = false
    const stripe = {
      ...createStripe(),
      subscriptionSchedules: {
        retrieve: vi.fn(async () => ({
          id: 'sub_sched_example',
          status: released ? 'released' : 'active',
          end_behavior: 'release',
          metadata: {},
          current_phase: { start_date: phaseStart, end_date: periodEnd },
          phases: [{ start_date: phaseStart, end_date: periodEnd, currency: 'usd', discounts: [], items: [{ price: 'price_example', quantity: 1, discounts: [] }] }],
        })),
        release: vi.fn(),
        update: vi.fn(async () => {
          released = true
          throw new Error('This subscription schedule has already been released.')
        }),
      },
    }
    mockActiveSubscription('sub_123')
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      currency: 'usd',
      schedule: 'sub_sched_example',
      cancel_at_period_end: true,
      cancel_at: periodEnd,
      metadata: {},
      discounts: [],
      items: { data: [{ price: { id: 'price_example' }, current_period_end: periodEnd, discounts: [] }] },
    })

    await scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'unused')

    expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_example', expect.objectContaining({ end_behavior: 'cancel' }), expect.anything())
    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_123', expect.objectContaining({ cancel_at_period_end: true }))
  })

  it('leaves the schedule intact and fails cancel when updating the active schedule fails', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const phaseStart = periodEnd - 30 * 86400
    const stripe = {
      ...createStripe(),
      subscriptionSchedules: {
        retrieve: vi.fn(async () => ({
          id: 'sub_sched_example',
          status: 'active',
          end_behavior: 'release',
          metadata: {},
          current_phase: { start_date: phaseStart, end_date: periodEnd },
          phases: [
            { start_date: phaseStart, end_date: periodEnd, currency: 'usd', discounts: [], items: [{ price: 'price_example', quantity: 1, discounts: [] }] },
            { start_date: periodEnd, end_date: periodEnd + 30 * 86400, currency: 'usd', discounts: [], items: [{ price: 'price_starter', quantity: 1, discounts: [] }] },
          ],
        })),
        release: vi.fn(),
        update: vi.fn(async () => { throw new Error('stripe unavailable') }),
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

    await expect(scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'unused')).rejects.toThrow('stripe unavailable')
    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled()
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })

  it('completes currency-schedule cancel when Stripe rejects direct cancellation_details updates', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    const discountEnd = periodEnd - 15 * 86400
    const schedule = {
      id: 'sub_sched_currency',
      status: 'active',
      subscription: 'sub_123',
      end_behavior: 'release',
      metadata: { capgo_currency_replaces: 'sub_previous' },
      current_phase: { start_date: periodEnd - 30 * 86400 },
      phases: [{ end_date: discountEnd }, { end_date: periodEnd }],
    }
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
      currency: 'eur',
      schedule: 'sub_sched_currency',
      cancel_at_period_end: false,
      cancel_at: null,
      metadata: { capgo_currency_replaces: 'sub_previous' },
      discounts: [{ id: 'di_example', end: discountEnd, source: { coupon: { metadata: {} } } }],
      items: { data: [{ price: { id: 'price_example' }, current_period_end: periodEnd }] },
    })
    stripe.subscriptions.update.mockRejectedValue(Object.assign(
      new Error('The subscription is managed by the subscription schedule `sub_sched_currency`, and updating any cancelation behavior directly is not allowed. Please update the schedule instead.'),
      { type: 'StripeInvalidRequestError' },
    ))

    const summary = await scheduleSubscriptionCancel(createContext(), createBillingContext(stripe), 'too_expensive')

    expect(stripe.subscriptionSchedules.release).not.toHaveBeenCalled()
    expect(stripe.subscriptionSchedules.update).toHaveBeenCalledWith('sub_sched_currency', expect.objectContaining({ end_behavior: 'cancel' }), expect.anything())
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

  it('falls back to clearing subscription cancel fields on resume if the schedule was concurrently released', async () => {
    const periodEnd = Math.floor(Date.now() / 1000) + 30 * 86400
    let released = false
    const stripe = {
      ...createStripe(),
      subscriptionSchedules: {
        retrieve: vi.fn(async () => ({ id: 'sub_sched_example', status: released ? 'released' : 'active', end_behavior: 'cancel', metadata: {} })),
        update: vi.fn(async () => {
          released = true
          throw new Error('Cannot update a released schedule')
        }),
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
      cancel_at: periodEnd,
      metadata: {},
      discounts: [],
      items: { data: [{ price: { id: 'price_example' }, current_period_end: periodEnd, discounts: [] }] },
    })
    stripe.subscriptions.update.mockResolvedValue({ id: 'sub_123', status: 'active', currency: 'usd' })

    await resumeSubscription(createContext(), createBillingContext(stripe))

    expect(stripe.subscriptions.update).toHaveBeenCalledWith('sub_123', {
      cancel_at: '',
      metadata: { capgo_currency_transition: '', capgo_currency_transition_end: '' },
      cancellation_details: { feedback: '', comment: '' },
    }, expect.anything())
  })
})
