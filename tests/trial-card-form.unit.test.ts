// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp, h, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import CardFormModal from '../src/components/billing/CardFormModal.vue'
import Spinner from '../src/components/Spinner.vue'

const stripe = vi.hoisted(() => ({
  confirmSetup: vi.fn(),
  savePaymentMethod: vi.fn(async () => ({ card: null })),
}))
vi.mock('~/components/billing/BillingModal.vue', () => ({ default: { template: '<div><slot /></div>' } }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn() } }))
vi.mock('~/services/capgoApi', () => ({ getCapgoApiErrorCode: vi.fn() }))
vi.mock('~/services/stripe', () => ({
  createCardSetupIntent: async () => ({ publishableKey: 'pk_test_fixture', clientSecret: 'fixture' }),
  getStripeJs: async () => ({
    confirmSetup: stripe.confirmSetup,
    elements: () => ({
      create: () => ({
        on(event: string, handler: (state: { complete: boolean }) => void) {
          if (event === 'change')
            handler({ complete: true })
        },
        mount: vi.fn(),
      }),
      getElement: () => null,
    }),
  }),
  savePaymentMethod: stripe.savePaymentMethod,
}))

it.each([true, false])('saves the default card only while its organization stays selected (switch=%s)', async (switchOrg) => {
  vi.clearAllMocks()
  const active = ref('org-a')
  const saved = vi.fn()
  const confirmation = Promise.withResolvers<unknown>()
  stripe.confirmSetup.mockReturnValueOnce(confirmation.promise)
  const app = createApp({
    render: () => active.value === 'org-a' ? h(CardFormModal, { orgId: active.value, mode: 'setup', onSaved: saved }) : null,
  })
  app.component('Spinner', Spinner)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  const node = document.createElement('div')
  app.mount(node)
  try {
    const submit = node.querySelector<HTMLButtonElement>('[data-test="billing-card-submit"]')!
    expect(submit.disabled).toBe(true)
    await vi.waitFor(() => expect(submit.disabled).toBe(false))
    node.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(() => expect(stripe.confirmSetup).toHaveBeenCalledOnce())
    confirmation.resolve({ setupIntent: { id: 'seti_test', status: 'succeeded' } })
    if (switchOrg)
      active.value = 'org-b'
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(stripe.savePaymentMethod).toHaveBeenCalledTimes(switchOrg ? 0 : 1)
    expect(saved).toHaveBeenCalledTimes(switchOrg ? 0 : 1)
  }
  finally {
    app.unmount()
  }
})
