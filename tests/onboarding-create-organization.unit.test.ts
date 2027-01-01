import type { Json } from '../src/types/database.types'
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, shallowReactive } from 'vue'
import OnboardingSetupModeChoice from '../src/components/dashboard/OnboardingSetupModeChoice.vue'

// "Create organization" with the real write queue over a fake users row and API.
type Onboarding = Record<string, Json>
const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  saved: {} as Record<string, unknown>,
  write: vi.fn(),
  createOrganization: vi.fn(),
  fetchOrganizations: vi.fn(),
  replace: vi.fn(),
  toastError: vi.fn(),
}))
const main = shallowReactive({ auth: { email: 'new@example.com' }, plans: [], user: undefined as unknown as { id: string, first_name: string, email: string, onboarding: Onboarding } })

vi.mock('~/stores/main', () => ({ useMainStore: () => main }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({ organizations: [], hasOrganizations: false, fetchOrganizations: mocks.fetchOrganizations, setCurrentOrganization: vi.fn() }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: mocks.replace, resolve: () => ({ href: '/' }) }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('~/services/onboardingTracking', () => ({ sendOnboardingEvent: vi.fn() }))
vi.mock('~/services/paymentRequired', () => ({ isDirectOfferMetadata: () => false, onboardingPlanSubtitleKey: () => 'plan' }))
vi.mock('~/services/capgoApi', () => ({ getCapgoApiErrorCode: async () => undefined, invokeCapgoApi: mocks.createOrganization }))
for (const file of ['AppOnboardingHeader', 'BillingRegionChoice', 'InviteTeammateModal'])
  vi.doMock(`~/components/dashboard/${file}.vue`, () => ({ default: defineComponent({ setup: (_props, { expose }) => {
    expose({ openDialog: vi.fn() })
    return () => h('div')
  } }) }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ from: () => ({
    update: ({ onboarding }: { onboarding: Onboarding }) => ({ eq: () => ({ filter: (_column: string, _operator: string, expected: string) => ({ select: () => ({ maybeSingle: () => mocks.write(onboarding, expected) }) }) }) }),
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { onboarding: mocks.saved }, error: null }) }) }),
  }) }),
}))

let app: ReturnType<typeof createApp> | undefined
async function openPlan() {
  const { default: component } = await import('../src/components/dashboard/OnboardingSetupModeChoice.vue')
  const container = document.createElement('div')
  app = createApp(component as typeof OnboardingSetupModeChoice, { initialScreen: 'ai' })
  app.mount(container)
  await nextTick()
  return {
    pick: async (goal: string) => {
      const input = container.querySelector<HTMLInputElement>(`[data-test="onboarding-ai-goal-${goal}"] input`)!
      input.checked = true
      input.dispatchEvent(new Event('change'))
      await nextTick()
    },
    create: async () => {
      const plan = container.querySelector<HTMLInputElement>('[data-test="onboarding-ai-plan-options"] input')!
      plan.checked = true
      plan.dispatchEvent(new Event('change'))
      await nextTick()
      container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.calls = []
  mocks.saved = { org_name: 'Example Company', setup_mode: 'ai' }
  main.user = { id: 'new-user', first_name: 'Example', email: 'new@example.com', onboarding: mocks.saved as Onboarding }
  // Compare-and-swap on the saved row, like the real update.
  mocks.write.mockImplementation(async (onboarding: Onboarding, expected: string) => {
    mocks.calls.push(`write:${Object.keys(onboarding).filter(key => JSON.stringify(onboarding[key]) !== JSON.stringify(mocks.saved[key])).join(',')}`)
    if (expected !== JSON.stringify(mocks.saved))
      return { data: null, error: null }
    mocks.saved = onboarding
    return { data: { onboarding }, error: null }
  })
  mocks.createOrganization.mockImplementation(async () => {
    mocks.calls.push('create')
    return { data: { id: 'org-1' }, error: null }
  })
  mocks.fetchOrganizations.mockImplementation(async () => {
    mocks.calls.push('reload')
  })
})
afterEach(() => {
  app?.unmount()
  app = undefined
  vi.restoreAllMocks()
})

describe('create organization', () => {
  it('saves the goal before the organization, then scopes it beside the reload', async () => {
    const page = await openPlan()
    await page.pick('ota')
    await page.create()
    await vi.waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/onboarding/ai?org=org-1'))
    const created = mocks.calls.indexOf('create')
    expect(mocks.calls.slice(created - 1, created + 1)).toEqual(['write:', 'create'])
    expect(mocks.calls.slice(created + 1).sort()).toEqual(['reload', 'write:ai_setup_org_id'])
    expect(mocks.saved).toEqual({ org_name: 'Example Company', setup_mode: 'ai', intent: 'ota', ai_setup_org_id: 'org-1' })
  })

  it('opens the next page only once the last write is done, and reports it when it fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const page = await openPlan()
    await page.pick('ota')
    await vi.waitFor(() => expect(mocks.saved.intent).toBe('ota'))
    let failWrite!: () => void
    const write = mocks.write.getMockImplementation()!
    mocks.write.mockImplementationOnce(write).mockImplementationOnce(() => new Promise((resolve) => {
      failWrite = () => resolve({ data: null, error: new Error('offline') })
    }))
    await page.create()
    await vi.waitFor(() => expect(mocks.calls).toContain('reload'))
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(mocks.replace).not.toHaveBeenCalled()
    failWrite()
    await vi.waitFor(() => expect(mocks.replace).toHaveBeenCalledOnce())
    expect(warn).toHaveBeenCalledWith('Cannot scope AI onboarding progress to the new organization')
  })
})
