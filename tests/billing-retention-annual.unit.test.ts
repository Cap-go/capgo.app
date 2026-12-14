// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  getTrialPlan: vi.fn(),
  scheduleTrialPlan: vi.fn(),
  pushEvent: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}))

vi.mock('~/composables/useNativeChrome', () => ({
  nativeNavbarSegmentsSupported: ref(false),
  useNativeNavbarSegments: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.test' }),
}))

vi.mock('~/services/posthog', () => ({
  pushEvent: mocks.pushEvent,
}))

vi.mock('~/services/stripe', () => ({
  getTrialPlan: mocks.getTrialPlan,
  scheduleTrialPlan: mocks.scheduleTrialPlan,
  formatStripeAmount: (amount: number, currency: string) => `${currency.toUpperCase()} ${(amount / 100).toFixed(2)}`,
}))

const { default: TrialPlanOfferModal } = await import('../src/components/billing/TrialPlanOfferModal.vue')

describe('TrialPlanOfferModal yearly default and interval toggle', () => {
  afterEach(() => {
    document.body.replaceChildren()
    vi.clearAllMocks()
  })

  beforeEach(() => {
    mocks.getTrialPlan.mockResolvedValue({
      card: { id: 'pm_1', brand: 'visa', last4: '4242', expMonth: 6, expYear: 2029 },
      plan: {
        planName: 'Maker',
        productId: 'prod_maker',
        amount: 3900,
        currency: 'usd',
        interval: 'month',
        startsAt: '2026-12-31T00:00:00.000Z',
        scheduled: false,
      },
      plans: [
        { productId: 'prod_solo', planName: 'Solo', amount: 1400, yearlyAmount: 14000, currency: 'usd' },
        { productId: 'prod_maker', planName: 'Maker', amount: 3900, yearlyAmount: 39000, currency: 'usd' },
        { productId: 'prod_team', planName: 'Team', amount: 9900, yearlyAmount: 99000, currency: 'usd' },
      ],
    })
    mocks.scheduleTrialPlan.mockResolvedValue({
      plan: {
        planName: 'Maker',
        productId: 'prod_maker',
        amount: 39000,
        currency: 'usd',
        interval: 'year',
        startsAt: '2026-12-31T00:00:00.000Z',
        scheduled: true,
      },
    })
  })

  function mountOfferModal() {
    const onScheduled = vi.fn()
    const onClose = vi.fn()
    const root = document.createElement('div')
    document.body.appendChild(root)
    const app = createApp({
      render: () => h(TrialPlanOfferModal, {
        orgId: 'org_test',
        source: 'billing',
        onScheduled,
        onClose,
      }),
    })
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount(root)
    return { app, root, onScheduled, onClose }
  }

  it('defaults to yearly (2 months free) and schedules yearly interval', async () => {
    const { onScheduled } = mountOfferModal()
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="trial-plan-interval-toggle"]')).toBeTruthy())
    const yearBtn = document.body.querySelector('[data-test="trial-plan-interval-toggle"] [data-tab="year"]') as HTMLButtonElement
    const monthBtn = document.body.querySelector('[data-test="trial-plan-interval-toggle"] [data-tab="month"]') as HTMLButtonElement
    expect(yearBtn.getAttribute('aria-pressed')).toBe('true')
    expect(monthBtn.getAttribute('aria-pressed')).toBe('false')
    expect(document.body.textContent).toContain('USD 390.00')

    ;(document.body.querySelector('[data-test="trial-plan-offer-accept"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(onScheduled).toHaveBeenCalledOnce())
    expect(mocks.scheduleTrialPlan).toHaveBeenCalledWith('org_test', 'prod_maker', 'year')
  })

  it('allows switching to monthly before scheduling', async () => {
    const { onScheduled } = mountOfferModal()
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="trial-plan-interval-toggle"] [data-tab="month"]')).toBeTruthy())
    const monthBtn = document.body.querySelector('[data-test="trial-plan-interval-toggle"] [data-tab="month"]') as HTMLButtonElement
    monthBtn.click()
    await nextTick()
    expect(monthBtn.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.textContent).toContain('USD 39.00')

    ;(document.body.querySelector('[data-test="trial-plan-offer-accept"]') as HTMLButtonElement).click()
    await vi.waitFor(() => expect(onScheduled).toHaveBeenCalledOnce())
    expect(mocks.scheduleTrialPlan).toHaveBeenCalledWith('org_test', 'prod_maker', 'month')
  })

  it('disables the inline interval Tabs while scheduling is in flight', async () => {
    let resolveSchedule!: (value: unknown) => void
    mocks.scheduleTrialPlan.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSchedule = resolve
    }))

    const { onScheduled } = mountOfferModal()
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="trial-plan-interval-toggle"]')).toBeTruthy())

    ;(document.body.querySelector('[data-test="trial-plan-offer-accept"]') as HTMLButtonElement).click()
    await nextTick()

    const fieldset = document.body.querySelector('[data-test="trial-plan-interval-toggle"]') as HTMLFieldSetElement
    const monthBtn = fieldset.querySelector('[data-tab="month"]') as HTMLButtonElement
    expect(fieldset.disabled).toBe(true)
    expect(monthBtn.disabled).toBe(true)
    monthBtn.click()
    await nextTick()
    expect(monthBtn.getAttribute('aria-pressed')).toBe('false')

    resolveSchedule({
      plan: {
        planName: 'Maker',
        productId: 'prod_maker',
        amount: 39000,
        currency: 'usd',
        interval: 'year',
        startsAt: '2026-12-31T00:00:00.000Z',
        scheduled: true,
      },
    })
    await vi.waitFor(() => expect(onScheduled).toHaveBeenCalledOnce())
  })
})
