// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import Spinner from '../src/components/Spinner.vue'

const mocks = vi.hoisted(() => ({
  checkPermissions: vi.fn(),
  ledger: vi.fn(),
  order: vi.fn().mockReturnThis(),
  getCreditPricingSteps: vi.fn(),
  getCreditAutoTopUp: vi.fn(),
  getCreditQuote: vi.fn(),
  startCreditTopUp: vi.fn(),
  completeCreditTopUp: vi.fn(),
  getBillingOverview: vi.fn(),
  payOpenInvoice: vi.fn(),
  resumeSubscription: vi.fn(),
  switchSubscriptionToYearly: vi.fn(),
  scheduleTrialPlan: vi.fn(),
  cancelTrialPlan: vi.fn(),
  removeBackupCard: vi.fn(),
  awaitInitialLoad: vi.fn(),
  fetchOrganizations: vi.fn(),
  setCurrentOrganization: vi.fn(),
  routerReplace: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
}))

const currentOrganization = ref<{ gid: string, trial_left?: number } | null>({ gid: 'org-a', trial_left: 7 })
const routeQuery = ref<Record<string, unknown>>({})

vi.mock('vue-router', () => ({
  useRoute: () => ({
    get query() {
      return routeQuery.value
    },
  }),
  useRouter: () => ({
    replace: mocks.routerReplace,
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
  },
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
}))

vi.mock('~/services/console', () => ({
  getCreditPricingSteps: mocks.getCreditPricingSteps,
  useConsole: () => ({
    from: () => ({
      select() { return this },
      eq() { return this },
      order: mocks.order,
      limit: mocks.ledger,
    }),
  }),
}))

vi.mock('~/services/stripe', () => ({
  getCreditAutoTopUp: mocks.getCreditAutoTopUp,
  getCreditQuote: mocks.getCreditQuote,
  startCreditTopUp: mocks.startCreditTopUp,
  completeCreditTopUp: mocks.completeCreditTopUp,
  cancelTrialPlan: mocks.cancelTrialPlan,
  formatStripeAmount: (amount: number, currency: string) => `${currency.toUpperCase()} ${(amount / 100).toFixed(2)}`,
  getBillingOverview: mocks.getBillingOverview,
  payOpenInvoice: mocks.payOpenInvoice,
  removeBackupCard: mocks.removeBackupCard,
  resumeSubscription: mocks.resumeSubscription,
  switchSubscriptionToYearly: mocks.switchSubscriptionToYearly,
  scheduleTrialPlan: mocks.scheduleTrialPlan,
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({ NavTitle: '' }),
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization,
    awaitInitialLoad: mocks.awaitInitialLoad,
    fetchOrganizations: mocks.fetchOrganizations,
    setCurrentOrganization: mocks.setCurrentOrganization,
  }),
}))

const stubComponent = (name: string) => defineComponent({
  name,
  props: ['orgId', 'mode', 'permission'],
  template: `<div :data-stub="name" :data-org-id="orgId" :data-mode="mode" :data-permission="permission" />`,
  setup: () => ({ name }),
})

vi.mock('~/components/billing/BillingInvoiceEmails.vue', () => ({ default: stubComponent('BillingInvoiceEmails') }))
vi.mock('~/components/billing/BillingInvoices.vue', () => ({ default: stubComponent('BillingInvoices') }))
vi.mock('~/components/billing/BillingProfileSection.vue', () => ({ default: stubComponent('BillingProfileSection') }))
vi.mock('~/components/billing/BillingSubscriptionDiscounts.vue', () => ({ default: stubComponent('BillingSubscriptionDiscounts') }))
vi.mock('~/components/billing/CancelPlanModal.vue', () => ({ default: stubComponent('CancelPlanModal') }))
vi.mock('~/components/billing/CardFormModal.vue', () => ({ default: stubComponent('CardFormModal') }))
vi.mock('~/components/billing/TrialPlanOfferModal.vue', () => ({ default: stubComponent('TrialPlanOfferModal') }))
vi.mock('~/components/billing/TrialPlanStartNowModal.vue', () => ({ default: stubComponent('TrialPlanStartNowModal') }))
vi.mock('~/components/RbacPermissionOnlyModal.vue', () => ({ default: stubComponent('RbacPermissionOnlyModal') }))

vi.mock('~/components/billing/BillingModal.vue', () => ({
  default: defineComponent({ template: '<div data-stub="BillingModal"><slot /></div>' }),
}))
vi.mock('~/components/billing/EmbeddedCheckoutModal.vue', () => ({ default: stubComponent('EmbeddedCheckoutModal') }))

const { default: CreditsPage } = await import('../src/pages/settings/organization/Credits.vue')
const { default: BillingPage } = await import('../src/pages/settings/organization/Billing.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeOverview(overrides: Record<string, unknown> = {}) {
  return {
    publishableKey: 'pk_test_123',
    card: { id: 'pm_1', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
    backupCard: null,
    subscription: {
      status: 'active',
      cancelAtPeriodEnd: true,
      cancelAt: '2026-12-31T00:00:00.000Z',
      currentPeriodEnd: '2026-12-31T00:00:00.000Z',
    },
    openInvoice: { id: 'in_1', amountDue: 5000, currency: 'usd', paymentProcessing: false },
    invoices: [],
    trialPlan: null,
    ...overrides,
  }
}

async function mountBilling(page: typeof BillingPage | typeof CreditsPage = BillingPage) {
  document.body.innerHTML = '<div id="app"></div>'
  app = createApp(page)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('Spinner', Spinner)
  app.component('RouterLink', defineComponent({
    props: ['to'],
    template: '<a><slot /></a>',
  }))
  app.mount('#app')
  await settle()
}

describe('billing page race guards and error recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    currentOrganization.value = { gid: 'org-a', trial_left: 7 }
    routeQuery.value = {}
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.checkPermissions.mockResolvedValue(true)
    mocks.getBillingOverview.mockResolvedValue(makeOverview())
    mocks.payOpenInvoice.mockResolvedValue({ status: 'paid' })
    mocks.resumeSubscription.mockResolvedValue(undefined)
    mocks.switchSubscriptionToYearly.mockResolvedValue({ subscription: { status: 'active', interval: 'year' }, planName: 'Maker' })
    mocks.scheduleTrialPlan.mockResolvedValue({ plan: { planName: 'Solo', startsAt: '2026-12-31T00:00:00.000Z' } })
    mocks.cancelTrialPlan.mockResolvedValue(undefined)
    mocks.fetchOrganizations.mockResolvedValue(undefined)
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
  })

  it('finalizes checkout once and loads one set of credit data per organization', async () => {
    currentOrganization.value = null
    routeQuery.value = { creditCheckout: 'success', session_id: 'cs_example' }
    mocks.routerReplace.mockImplementationOnce(({ query }) => {
      routeQuery.value = query
    })
    mocks.awaitInitialLoad.mockImplementation(() => new Promise(() => {}))
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const reads = [mocks.ledger, mocks.getCreditPricingSteps, mocks.getCreditAutoTopUp, mocks.getCreditQuote]
    await mountBilling(CreditsPage)
    currentOrganization.value = { gid: 'org-a' }
    await settle()
    expect(mocks.completeCreditTopUp.mock.calls).toEqual([['org-a', 'cs_example']])
    expect(reads.map(read => read.mock.calls.length)).toEqual([1, 1, 1, 1])

    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(reads.map(read => read.mock.calls.length)).toEqual([2, 2, 2, 2])
    expect(mocks.completeCreditTopUp).toHaveBeenCalledTimes(1)

    document.querySelector<HTMLButtonElement>('[data-test="credits-table"] button[aria-label="Refresh"]')!.click()
    await settle()
    expect(reads.map(read => read.mock.calls.length)).toEqual([3, 2, 3, 3])
  })

  it('keeps transactions tied at the ledger batch boundary exactly once', async () => {
    const timestamp = '2026-11-20T12:00:00.123456+00:00'
    const rows = Array.from({ length: 501 }, (_, i) => ({
      id: 501 - i,
      occurred_at: timestamp,
      transaction_type: 'grant',
      amount: 1,
      balance_after: 501 - i,
    }))
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const cursor = vi.fn(async () => ({ data: rows.slice(500), error: null }))
    mocks.ledger.mockResolvedValueOnce({ data: rows, error: null }).mockReturnValueOnce({
      lt: async () => ({ data: [], error: null }),
      or: cursor,
    })
    await mountBilling(CreditsPage)
    const ledger = document.querySelector('[data-test="credits-table"]')!
    const next = Array.from(ledger.querySelectorAll('button')).find(button => button.textContent.trim() === 'Next')!
    expect(ledger.textContent).toContain('+500.00')
    next.click()
    await settle()
    expect(ledger.textContent).toContain('+501.00')
    expect(next.disabled).toBe(true)
    expect(cursor).toHaveBeenCalledWith(`occurred_at.lt.${timestamp},and(occurred_at.eq.${timestamp},id.lt.2)`)
    expect(mocks.order.mock.calls).toEqual([
      ['occurred_at', { ascending: false }],
      ['id', { ascending: false }],
      ['occurred_at', { ascending: false }],
      ['id', { ascending: false }],
    ])
  })

  it('advances to the older ledger batch for the current organization', async () => {
    const row = (day: number) => ({
      id: day,
      occurred_at: `2026-11-${day}T12:00:00Z`,
      transaction_type: 'grant',
      amount: day,
      balance_after: day,
    })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const first = Array.from({ length: 501 }, (_, i) => ({ ...row(20 - Math.floor(i / 100)), id: 501 - i }))
    const older = vi.fn(async () => ({ data: [row(16), row(15)], error: null }))
    mocks.ledger.mockResolvedValueOnce({ data: first, error: null }).mockReturnValueOnce({ or: older })
    await mountBilling(CreditsPage)
    const ledger = document.querySelector('[data-test="credits-table"]')!
    const next = Array.from(ledger.querySelectorAll('button')).find(button => button.textContent.trim() === 'Next')!
    next.click()
    await settle()
    expect(older).toHaveBeenCalledWith(`occurred_at.lt.${row(17).occurred_at},and(occurred_at.eq.${row(17).occurred_at},id.lt.102)`)
    expect(ledger.textContent).toContain('15.00')
    expect(next.disabled).toBe(true)
  })

  it.each(['initial', 'pagination'])('ignores a late %s ledger response after switching organizations', async (phase) => {
    const row = (day: number, amount: number) => ({
      occurred_at: `2026-11-${day}T12:00:00Z`,
      transaction_type: 'grant',
      amount,
      balance_after: amount,
    })
    const pending = Promise.withResolvers<{ data: ReturnType<typeof row>[], error: null }>()
    mocks.getCreditPricingSteps.mockResolvedValue([])
    if (phase === 'pagination') {
      mocks.ledger.mockResolvedValueOnce({ data: Array.from({ length: 501 }, (_, i) => ({ ...row(20, 1), id: 501 - i })), error: null })
      mocks.ledger.mockReturnValueOnce({ or: () => pending.promise })
    }
    else {
      mocks.ledger.mockReturnValueOnce(pending.promise)
    }
    mocks.ledger.mockResolvedValueOnce({ data: [row(22, 234)], error: null })
    await mountBilling(CreditsPage)
    const ledger = () => document.querySelector('[data-test="credits-table"]')!
    if (phase === 'pagination') {
      const next = Array.from(ledger().querySelectorAll('button')).find(button => button.textContent.trim() === 'Next')!
      next.click()
      await settle()
      expect(mocks.ledger).toHaveBeenCalledTimes(2)
    }
    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(ledger().textContent).toContain('234')
    const visible = ledger().textContent
    pending.resolve({ data: [row(19, 987)], error: null })
    await settle()
    expect(ledger().textContent).toBe(visible)
  })

  it.each([
    ['switch', 'success'],
    ['switch', 'failure'],
    ['refresh', 'success'],
    ['refresh', 'failure'],
  ])('ignores a stale quote after %s with late %s', async (action, outcome) => {
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const first = Promise.withResolvers<{ currency: string, unitPrice: number }>()
    mocks.getCreditQuote.mockReturnValueOnce(first.promise)
    if (action === 'switch')
      mocks.getCreditQuote.mockResolvedValueOnce({ currency: 'gbp', unitPrice: 1 })
    mocks.getCreditQuote.mockResolvedValueOnce({ currency: 'eur', unitPrice: 2 })
    await mountBilling(CreditsPage)
    if (action === 'switch') {
      currentOrganization.value = { gid: 'org-b' }
      await settle()
      currentOrganization.value = { gid: 'org-a' }
    }
    else {
      document.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click()
    }
    await settle()
    expect(document.body.textContent).toContain('EUR')
    if (outcome === 'success')
      first.resolve({ currency: 'usd', unitPrice: 3 })
    else
      first.reject(new Error('stale quote'))
    await settle()
    expect(document.body.textContent).toContain('EUR')
    expect(document.body.textContent).not.toContain(messages['credits-currency-error'])
  })

  it.each([true, false])('only reports checkout failure for the active selection (switched=%s)', async (switched) => {
    routeQuery.value = { creditCheckout: 'success', session_id: 'cs_example' }
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const completion = Promise.withResolvers<void>()
    mocks.completeCreditTopUp.mockReturnValueOnce(completion.promise)
    await mountBilling(CreditsPage)
    expect(mocks.completeCreditTopUp).toHaveBeenCalledOnce()
    if (switched) {
      currentOrganization.value = { gid: 'org-b' }
      await settle()
    }
    completion.reject(new Error('checkout unavailable'))
    await settle()
    expect(mocks.toastError).toHaveBeenCalledTimes(switched ? 0 : 1)
  })

  it.each(['open', 'pending'])('discards an %s embedded checkout when switching organizations', async (phase) => {
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const checkout = Promise.withResolvers<{ kind: string, sessionId: string }>()
    mocks.startCreditTopUp.mockReturnValueOnce(checkout.promise)
    await mountBilling(CreditsPage)
    document.querySelector<HTMLButtonElement>('[data-test="credits-add-button"]')!.click()
    await settle()
    document.querySelector('#credits-top-up-form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await settle()
    expect(mocks.startCreditTopUp).toHaveBeenCalledOnce()
    const modal = () => document.querySelector('[data-stub="EmbeddedCheckoutModal"]')
    const session = { kind: 'embedded', sessionId: 'cs_example' }
    if (phase === 'open') {
      checkout.resolve(session)
      await settle()
      expect(modal()).not.toBeNull()
    }
    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(document.querySelector('[data-test="credits-table"]')).not.toBeNull()
    expect(modal()).toBeNull()
    expect(document.querySelector('#credits-top-up-form')).toBeNull()
    currentOrganization.value = { gid: 'org-a' }
    await settle()
    checkout.resolve(session)
    await settle()
    expect(modal()).toBeNull()
    expect(mocks.completeCreditTopUp).not.toHaveBeenCalled()
  })

  it('ignores a stale update denial after switching away and back', async () => {
    routeQuery.value = { creditCheckout: 'success', session_id: 'cs_example' }
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const permission = Promise.withResolvers<boolean>()
    mocks.checkPermissions.mockReturnValueOnce(permission.promise)
    await mountBilling(CreditsPage)
    expect(mocks.checkPermissions).toHaveBeenCalledWith('org.update_billing', { orgId: 'org-a' })
    currentOrganization.value = { gid: 'org-b' }
    await settle()
    currentOrganization.value = { gid: 'org-a' }
    await settle()
    permission.resolve(false)
    await settle()
    expect(document.querySelector('[data-stub="RbacPermissionOnlyModal"]')).toBeNull()
    expect(mocks.completeCreditTopUp).not.toHaveBeenCalled()
  })

  it('keeps a pending checkout scoped to the organization that requested permission', async () => {
    routeQuery.value = { creditCheckout: 'success', session_id: 'cs_example' }
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    mocks.getCreditPricingSteps.mockResolvedValue([])
    const permission = Promise.withResolvers<boolean>()
    mocks.checkPermissions.mockReturnValueOnce(permission.promise)
    await mountBilling(CreditsPage)
    expect(mocks.checkPermissions).toHaveBeenCalledWith('org.update_billing', { orgId: 'org-a' })
    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(mocks.completeCreditTopUp).not.toHaveBeenCalled()
    permission.resolve(true)
    await settle()
    expect(mocks.completeCreditTopUp.mock.calls).toEqual([['org-a', 'cs_example']])
    expect(mocks.setCurrentOrganization).not.toHaveBeenCalled()
    expect(mocks.routerReplace).toHaveBeenCalledTimes(1)
    expect(mocks.checkPermissions).toHaveBeenLastCalledWith('org.read_billing', { orgId: 'org-b' })
  })

  it('completes credits checkout without loading data when read permission is denied', async () => {
    routeQuery.value = { creditCheckout: 'success', session_id: 'cs_example' }
    mocks.checkPermissions.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await mountBilling(CreditsPage)
    expect(mocks.completeCreditTopUp).toHaveBeenCalledOnce()
    expect(mocks.checkPermissions.mock.calls.map(([permission]) => permission)).toEqual(['org.update_billing', 'org.read_billing'])
    expect(mocks.ledger).not.toHaveBeenCalled()
    expect(mocks.getCreditPricingSteps).not.toHaveBeenCalled()
    expect(mocks.getCreditAutoTopUp).not.toHaveBeenCalled()
    expect(mocks.getCreditQuote).not.toHaveBeenCalled()
  })

  it('loads one overview on cold start and one per subsequent organization switch', async () => {
    currentOrganization.value = null
    mocks.awaitInitialLoad.mockImplementationOnce(async () => {
      currentOrganization.value = { gid: 'org-a' }
      await nextTick()
    })
    await mountBilling()
    expect([mocks.checkPermissions.mock.calls.length, mocks.getBillingOverview.mock.calls.length]).toEqual([1, 1])
    expect(mocks.getBillingOverview.mock.calls).toEqual([['org-a']])

    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(mocks.getBillingOverview.mock.calls).toEqual([['org-a'], ['org-b']])
  })

  it('uses the linked organization and accepts switches while the app catalog stalls', async () => {
    currentOrganization.value = null
    mocks.awaitInitialLoad.mockImplementationOnce(() => new Promise(() => {}))
    routeQuery.value = { oid: 'org-b' }
    mocks.setCurrentOrganization.mockImplementationOnce((gid: string) => {
      currentOrganization.value = { gid }
    })
    await mountBilling()
    currentOrganization.value = { gid: 'org-a' }
    await settle()
    expect(mocks.getBillingOverview.mock.calls).toEqual([['org-b']])
    currentOrganization.value = { gid: 'org-c' }
    await settle()
    expect(mocks.getBillingOverview.mock.calls).toEqual([['org-b'], ['org-c']])
  })

  it('loads credits after a rejected catalog and handles later organization switches', async () => {
    currentOrganization.value = null
    mocks.awaitInitialLoad.mockRejectedValue(new Error('catalog failed'))
    mocks.ledger.mockResolvedValue({ data: [], error: null })
    await mountBilling(CreditsPage)
    currentOrganization.value = { gid: 'org-a' }
    await settle()
    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(mocks.ledger).toHaveBeenCalledTimes(2)
  })

  it('only loads the linked organization when opening a billing email', async () => {
    routeQuery.value = { oid: 'org-b' }
    mocks.setCurrentOrganization.mockImplementationOnce((gid: string) => {
      currentOrganization.value = { gid }
    })
    await mountBilling()
    expect(mocks.getBillingOverview.mock.calls).toEqual([['org-b']])
  })

  it('keeps the mounted setup intent when a saved-card retry fails late', async () => {
    const payment = Promise.withResolvers<{ status: string }>()
    mocks.payOpenInvoice.mockReturnValueOnce(payment.promise)
    await mountBilling()
    document.querySelector<HTMLButtonElement>('[data-test="billing-pay-now"]')!.click()
    await settle()
    expect(mocks.payOpenInvoice).toHaveBeenCalledOnce()
    document.querySelector<HTMLButtonElement>('[data-test="billing-update-card"]')!.click()
    await settle()
    const mode = () => document.querySelector('[data-stub="CardFormModal"]')?.getAttribute('data-mode')
    expect(mode()).toBe('setup')
    payment.resolve({ status: 'failed' })
    await settle()
    expect(mode()).toBe('setup')
  })

  it('locks payNow before async permission check and prevents double payment calls', async () => {
    let resolvePerm!: (allowed: boolean) => void
    mocks.checkPermissions
      .mockResolvedValueOnce(true) // read_billing
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolvePerm = resolve
      }))

    await mountBilling()
    const payBtn = document.querySelector<HTMLButtonElement>('[data-test="billing-pay-now"]')!
    payBtn.click()
    payBtn.click()
    await settle()

    expect(mocks.checkPermissions).toHaveBeenCalledTimes(2)
    expect(mocks.checkPermissions).toHaveBeenLastCalledWith('org.update_billing', { orgId: 'org-a' })
    expect(payBtn.disabled).toBe(true)

    resolvePerm(true)
    await settle()
    expect(mocks.payOpenInvoice).toHaveBeenCalledTimes(1)
    expect(mocks.payOpenInvoice).toHaveBeenCalledWith('org-a')
  })

  it('ignores stale permission denial and stale resume/trial mutations after switching organizations', async () => {
    let resolvePerm!: (allowed: boolean) => void
    mocks.checkPermissions
      .mockResolvedValueOnce(true) // org-a read_billing
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolvePerm = resolve
      })) // org-a resume update_billing
      .mockResolvedValue(true) // org-b read_billing

    await mountBilling()
    document.querySelector<HTMLButtonElement>('[data-test="billing-resume"]')!.click()
    await nextTick()

    // Switch org while org-a permission check is still pending.
    currentOrganization.value = { gid: 'org-b', trial_left: 7 }
    await settle()

    // Old permission denial for org-a must not open permission modal on org-b.
    resolvePerm(false)
    await settle()
    expect(document.querySelector('[data-stub="RbacPermissionOnlyModal"]')).toBeNull()
    expect(mocks.resumeSubscription).not.toHaveBeenCalled()

    // Now start resume on org-b, resolve API after switching to org-c -> must not toast on org-c.
    let resolveResume!: () => void
    mocks.resumeSubscription.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveResume = resolve
    }))
    document.querySelector<HTMLButtonElement>('[data-test="billing-resume"]')!.click()
    await settle()
    expect(mocks.resumeSubscription).toHaveBeenCalledWith('org-b')

    currentOrganization.value = { gid: 'org-c', trial_left: 7 }
    await settle()
    resolveResume()
    await settle()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('resets card and cancel modals when switching organizations and blocks stale modal opens', async () => {
    mocks.getBillingOverview.mockResolvedValue(makeOverview({
      subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: '2026-12-31T00:00:00.000Z' },
    }))
    await mountBilling()

    document.querySelector<HTMLButtonElement>('[data-test="billing-update-card"]')!.click()
    await settle()
    expect(document.querySelector('[data-stub="CardFormModal"]')).not.toBeNull()

    // Switching organization closes the card modal.
    currentOrganization.value = { gid: 'org-b', trial_left: 7 }
    await settle()
    expect(document.querySelector('[data-stub="CardFormModal"]')).toBeNull()

    // Start openCancel, switch org before permission resolves -> modal must not open.
    let resolveCancelPerm!: (allowed: boolean) => void
    mocks.checkPermissions.mockImplementationOnce(() => new Promise((resolve) => {
      resolveCancelPerm = resolve
    }))
    document.querySelector<HTMLButtonElement>('[data-test="billing-cancel"]')!.click()
    await nextTick()
    currentOrganization.value = { gid: 'org-c', trial_left: 7 }
    await settle()
    resolveCancelPerm(true)
    await settle()
    expect(document.querySelector('[data-stub="CancelPlanModal"]')).toBeNull()
  })

  it('clears isLoading when no organization is selected and handles awaitInitialLoad rejection', async () => {
    currentOrganization.value = null
    await mountBilling()
    expect(document.querySelector('output.inline-flex')).toBeNull()

    app?.unmount()
    app = undefined
    mocks.awaitInitialLoad.mockRejectedValueOnce(new Error('org load failed'))
    await mountBilling()
    expect(document.querySelector('[data-test="billing-load-error"]')).not.toBeNull()
    expect(document.querySelector('output.inline-flex')).toBeNull()

    currentOrganization.value = { gid: 'org-b' }
    await settle()
    expect(mocks.getBillingOverview.mock.calls).toEqual([['org-b']])
    expect(document.querySelector('[data-test="billing-load-error"]')).toBeNull()
  })

  it('locks startTrialPlan and stopTrialPlan before permission check and pins target org', async () => {
    mocks.getBillingOverview.mockResolvedValue(makeOverview({
      subscription: null,
      trialPlan: { planName: 'Solo', amount: 2900, currency: 'usd', startsAt: '2026-12-31T00:00:00.000Z', scheduled: false },
    }))
    let resolveStartPerm!: (allowed: boolean) => void
    mocks.checkPermissions
      .mockResolvedValueOnce(true) // read_billing
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveStartPerm = resolve
      }))

    await mountBilling()
    const startBtn = document.querySelector<HTMLButtonElement>('[data-test="billing-trial-plan-start"]')!
    startBtn.click()
    startBtn.click()
    await nextTick()

    expect(mocks.checkPermissions).toHaveBeenCalledTimes(2)
    expect(startBtn.disabled).toBe(true)

    resolveStartPerm(true)
    await settle()
    expect(mocks.scheduleTrialPlan).toHaveBeenCalledTimes(1)
    expect(mocks.scheduleTrialPlan).toHaveBeenCalledWith('org-a')

    // Now test stopTrialPlan with org switch while cancelTrialPlan is in flight.
    app?.unmount()
    app = undefined
    vi.clearAllMocks()
    currentOrganization.value = { gid: 'org-a', trial_left: 7 }
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.checkPermissions.mockResolvedValue(true)
    mocks.getBillingOverview.mockResolvedValue(makeOverview({
      subscription: null,
      trialPlan: { planName: 'Solo', amount: 2900, currency: 'usd', startsAt: '2026-12-31T00:00:00.000Z', scheduled: true },
    }))
    let resolveCancel!: () => void
    mocks.cancelTrialPlan.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveCancel = resolve
    }))

    await mountBilling()
    const cancelBtn = document.querySelector<HTMLButtonElement>('[data-test="billing-trial-plan-cancel"]')!
    cancelBtn.click()
    cancelBtn.click()
    await settle()
    expect(mocks.cancelTrialPlan).toHaveBeenCalledTimes(1)
    expect(mocks.cancelTrialPlan).toHaveBeenCalledWith('org-a')

    currentOrganization.value = { gid: 'org-b', trial_left: 7 }
    await settle()
    resolveCancel()
    await settle()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('shows the Switch to Yearly (2 months free) banner for active monthly subscribers and switches in 1 click', async () => {
    mocks.getBillingOverview.mockResolvedValue(makeOverview({
      subscription: {
        status: 'active',
        cancelAtPeriodEnd: false,
        cancelAt: null,
        currentPeriodEnd: '2026-12-31T00:00:00.000Z',
        interval: 'month',
        canSwitchToYearly: true,
      },
    }))

    await mountBilling()
    const banner = document.querySelector('[data-test="billing-switch-yearly-banner"]')
    expect(banner).toBeTruthy()
    const cta = document.querySelector<HTMLButtonElement>('[data-test="billing-switch-yearly-cta"]')!
    cta.click()
    await settle()

    expect(mocks.switchSubscriptionToYearly).toHaveBeenCalledTimes(1)
    expect(mocks.switchSubscriptionToYearly).toHaveBeenCalledWith('org-a')
    expect(mocks.toastSuccess).toHaveBeenCalled()
  })

  it('hides the Switch to Yearly banner when canSwitchToYearly is false', async () => {
    mocks.getBillingOverview.mockResolvedValue(makeOverview({
      subscription: {
        status: 'active',
        cancelAtPeriodEnd: false,
        cancelAt: null,
        currentPeriodEnd: '2026-12-31T00:00:00.000Z',
        interval: 'month',
        canSwitchToYearly: false,
      },
    }))

    await mountBilling()
    expect(document.querySelector('[data-test="billing-switch-yearly-banner"]')).toBeNull()
  })

  it('exposes paused status, badge, and early Resume button when subscription.pausedUntil is set', async () => {
    mocks.getBillingOverview.mockResolvedValue(makeOverview({
      subscription: {
        status: 'active',
        cancelAtPeriodEnd: false,
        cancelAt: null,
        currentPeriodEnd: '2026-06-01T00:00:00.000Z',
        pausedUntil: '2026-08-01T00:00:00.000Z',
      },
    }))

    await mountBilling()

    const badge = document.querySelector('[data-test="billing-subscription-paused-badge"]')
    expect(badge).not.toBeNull()
    expect(badge?.textContent?.trim()).toBe(messages['billing-subscription-paused-badge'])

    const status = document.querySelector('[data-test="billing-subscription-status"]')
    expect(status?.textContent).toContain('Billing paused until')
    expect(document.querySelector('[data-test="billing-switch-yearly-banner"]')).toBeNull()

    const resumeBtn = document.querySelector<HTMLButtonElement>('[data-test="billing-resume"]')
    expect(resumeBtn).not.toBeNull()
    expect(resumeBtn?.textContent?.trim()).toBe(messages['billing-resume-paused'])

    resumeBtn!.click()
    await settle()
    expect(mocks.resumeSubscription).toHaveBeenCalledTimes(1)
    expect(mocks.resumeSubscription).toHaveBeenCalledWith('org-a')
    expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['billing-resume-paused-success'])
  })
})
