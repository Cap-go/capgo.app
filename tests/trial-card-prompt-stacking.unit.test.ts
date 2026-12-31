// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import TrialCardPrompt from '../src/components/dashboard/TrialCardPrompt.vue'
import { setBillingModalOpen } from '../src/services/billingModalState'
import { useDialogV2Store } from '../src/stores/dialogv2'
import { readHandledTrialCardMilestones } from '../src/utils/trialCardPrompt'

const ORG = 'org_trial_example'
const mocks = vi.hoisted(() => ({
  routePath: '/app',
  getTrialPlan: vi.fn(),
  checkPermissions: vi.fn(),
  pushEvent: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: mocks.routePath, query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: null }) }))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => ({
    currentOrganization: { gid: ORG, paying: false, trial_left: 10 },
    getAppsByOrgId: () => [{ onboarding: { features: { ota: { succeeded_at: '2026-12-01T00:00:00Z' } } } }],
    awaitInitialLoad: vi.fn(),
    setCurrentOrganization: vi.fn(),
  }),
}))
vi.mock('~/services/console', () => ({ getLocalConfig: () => ({ apiHost: '' }), stripeEnabled: ref(true) }))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))
vi.mock('~/services/permissions', () => ({ checkPermissions: mocks.checkPermissions }))
vi.mock('~/services/posthog', () => ({ pushEvent: mocks.pushEvent }))
vi.mock('~/services/stripe', () => ({
  getTrialPlan: mocks.getTrialPlan,
  scheduleTrialPlan: vi.fn(),
  formatStripeAmount: () => '$14',
}))
vi.mock('~/components/billing/CardFormModal.vue', () => ({ default: { render: () => null } }))
vi.mock('~/components/billing/TrialPlanPicker.vue', () => ({ default: { render: () => null } }))

let app: App | undefined

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function promptShown() {
  return !!document.querySelector('[data-test="trial-card-prompt-add"]')
}

async function mount(before?: () => void) {
  const pinia = createPinia()
  setActivePinia(pinia)
  before?.()
  document.body.innerHTML = '<div id="app"></div>'
  app = createApp(TrialCardPrompt)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('Spinner', { render: () => h('span') })
  app.mount('#app')
  await settle()
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.routePath = '/app'
  localStorage.clear()
  mocks.checkPermissions.mockResolvedValue(true)
  mocks.getTrialPlan.mockResolvedValue({
    plan: { planName: 'Solo', productId: 'prod_solo', amount: 1400, currency: 'usd', startsAt: '2026-12-31T00:00:00Z', scheduled: false },
    plans: [],
    card: null,
  })
})

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
})

describe('trial card prompt stacking', () => {
  it('opens right away when no other dialog is open', async () => {
    await mount()
    expect(promptShown()).toBe(true)
  })

  it('waits for an open dialog and opens once it closes, without marking milestones meanwhile', async () => {
    let dialogStore!: ReturnType<typeof useDialogV2Store>
    await mount(() => {
      dialogStore = useDialogV2Store()
      dialogStore.openDialog({ id: 'changelog', title: 'Changelog' })
    })

    expect(promptShown()).toBe(false)
    expect(mocks.pushEvent).not.toHaveBeenCalled()
    expect(readHandledTrialCardMilestones(ORG)).toEqual([])

    await dialogStore.closeDialog()
    await settle()
    expect(promptShown()).toBe(true)
    expect(mocks.pushEvent).toHaveBeenCalledWith('trial_card_prompt_shown', '', expect.objectContaining({ org_id: ORG }))
    expect(mocks.pushEvent.mock.calls[0]?.[2]).not.toHaveProperty('ab_getting_started_lockin')
  })

  it('waits for another billing modal, and dismissing the prompt does not reopen it', async () => {
    setBillingModalOpen(true)
    await mount()
    expect(promptShown()).toBe(false)

    setBillingModalOpen(false)
    await settle()
    expect(promptShown()).toBe(true)

    document.querySelector<HTMLButtonElement>('[data-test="trial-card-prompt-later"]')!.click()
    await settle()
    expect(promptShown()).toBe(false)
    expect(readHandledTrialCardMilestones(ORG)).toEqual(['ota'])
  })

  it('stays closed on the plans page so it never follows a checkout', async () => {
    mocks.routePath = '/settings/organization/plans'
    setBillingModalOpen(true)
    await mount()
    setBillingModalOpen(false)
    await settle()
    expect(promptShown()).toBe(false)
    expect(mocks.getTrialPlan).not.toHaveBeenCalled()
    expect(readHandledTrialCardMilestones(ORG)).toEqual([])
  })
})
