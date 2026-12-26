// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { resetPricingModularExposureSession } from '../src/composables/usePricingModularExperiment.ts'
import PlansPage from '../src/pages/settings/organization/Plans.vue'

const mocks = vi.hoisted(() => ({
  checkPermissions: vi.fn(async () => true),
  getCurrentPlanNameOrg: vi.fn<(orgId: string) => Promise<string>>(),
  pushEvent: vi.fn(),
}))

const currentOrganization = ref<{ gid: string, paying: boolean }>({ gid: 'org-a', paying: true })
const routeState = reactive({ path: '/settings/organization/plans', query: {} as Record<string, string | undefined> })

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), resolve: () => ({ href: '#' }) }),
}))
vi.mock('vue-i18n', async importOriginal => ({
  ...await importOriginal<typeof import('vue-i18n')>(),
  useI18n: () => ({ t: (key: string) => key, locale: ref('en') }),
}))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('pinia', async importOriginal => ({
  ...await importOriginal<typeof import('pinia')>(),
  storeToRefs: (store: Record<string, unknown>) => store,
}))

vi.mock('~/components/billing/ModularAddonsCard.vue', () => ({
  default: defineComponent({
    props: { orgId: String, currentPlanName: String },
    setup: props => () => h('div', { 'data-test': 'modular-card' }, `${props.orgId}:${props.currentPlanName}`),
  }),
}))
vi.mock('~/composables/useBillingPaidAt', () => ({
  invalidateBillingPaidAtCache: vi.fn(),
  useBillingPaidAt: () => ({ paidAt: ref(null), billingLookupFailed: ref(false), trialSkipped: ref(false) }),
}))
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  getCurrentPlanNameOrg: mocks.getCurrentPlanNameOrg,
  getCreditPricingSteps: vi.fn(async () => []),
  useConsole: vi.fn(),
}))
vi.mock('~/services/enterpriseScale', async importOriginal => ({
  ...await importOriginal<typeof import('../src/services/enterpriseScale')>(),
  getOrgExtraMau: vi.fn(async () => 0),
}))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))
vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
  checkPermissionsWithStatus: vi.fn(async () => 'allowed'),
}))
vi.mock('~/services/planPrices', () => ({
  formatPlanAmount: (value: number) => `$${value}`,
  usePlanPrices: () => ({
    amountsFor: () => null,
    currencies: ref([]),
    currency: ref('usd'),
    discount: ref(null),
    failed: ref(false),
    hasPricesFor: () => true,
    hasRegionalPrice: ref(false),
    lockedCurrency: ref(null),
    lockedCurrencyUnavailable: ref(false),
    ready: ref(true),
    regionalDiscount: ref(null),
    regularAmountsFor: () => null,
    reload: vi.fn(),
    setCurrency: vi.fn(),
    setStandardPrice: vi.fn(),
    showsStandardPrice: ref(false),
    standardPrice: ref(false),
    usdRatioFor: () => 1,
  }),
}))
vi.mock('~/services/posthog', () => ({ pushEvent: mocks.pushEvent }))
vi.mock('~/services/stripe', () => ({
  BankTransferCheckoutError: class extends Error {},
  CheckoutAmountLimitError: class extends Error {},
  formatStripeAmount: vi.fn(),
  getTrialPlan: vi.fn(),
  startSubscriptionCheckout: vi.fn(),
  startTrialWithCard: vi.fn(),
}))
vi.mock('~/services/support', () => ({ openSupport: vi.fn() }))
vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn(async () => null), sendEventWithStatus: vi.fn<() => Promise<'delivered' | 'denied' | 'failed'>>(async () => 'delivered') }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({ openDialog: vi.fn(), onDialogDismiss: vi.fn(async () => true) }) }))
vi.mock('~/stores/main', () => ({
  useMainStore: () => ({
    auth: null,
    bestPlan: '',
    user: { id: 'user-1' },
    plans: ['Solo', 'Maker', 'Team', 'Enterprise'].map(name => ({
      name,
      stripe_id: `prod_${name}`,
      price_m: 10,
      price_y: 100,
      mau: 1000,
      storage: 1,
      bandwidth: 1,
      build_time_unit: 60,
      description: name,
    })),
  }),
}))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization,
    currentOrganizationFailed: false,
    awaitInitialLoad: vi.fn(async () => {}),
    getAllOrgs: () => new Map(),
    setCurrentOrganization: vi.fn(),
  }),
}))

let mounted: App | undefined
let root: HTMLDivElement
let planRequests: Record<string, (plan: string) => void>
let testId = 0
let orgA: string
let orgB: string

async function flushUi() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountPlans() {
  root = document.createElement('div')
  document.body.appendChild(root)
  mounted = createApp(PlansPage)
  mounted.mount(root)
  await flushUi()
}

async function answerPlan(orgId: string, plan: string) {
  planRequests[orgId](plan)
  await flushUi()
}

async function switchTo(gid: string) {
  currentOrganization.value = { gid, paying: true }
  await flushUi()
}

function exposures() {
  return mocks.pushEvent.mock.calls
    .filter(([event]) => event === 'pricing_modular_exp_exposed')
    .map(([, , props]) => `${props.org_id}:${props.current_plan}`)
}

const card = () => root.querySelector('[data-test="modular-card"]')?.textContent

beforeEach(() => {
  vi.clearAllMocks()
  resetPricingModularExposureSession()
  // Auto-imported in the page; the unit config has no auto-import plugin.
  vi.stubGlobal('useDisplayStore', () => ({ NavTitle: '' }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  for (const key of Object.keys(routeState.query))
    delete routeState.query[key]
  ;(globalThis as Record<string, unknown>).posthog = {
    getFeatureFlag: vi.fn(() => 'modular_addons'),
    onFeatureFlags: vi.fn(),
  }
  // Exposures are deduplicated per organization for the whole module lifetime.
  testId++
  orgA = `org-a-${testId}`
  orgB = `org-b-${testId}`
  currentOrganization.value = { gid: orgA, paying: true }
  planRequests = {}
  mocks.getCurrentPlanNameOrg.mockImplementation(orgId => new Promise((resolve) => {
    planRequests[orgId] = resolve
  }))
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  root.remove()
  delete (globalThis as Record<string, unknown>).posthog
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Plans.vue modular add-ons exposure and card visibility', () => {
  it('records nothing for an Enterprise organization selected after a non-Enterprise one', async () => {
    await mountPlans()
    expect(exposures()).toEqual([])
    await answerPlan(orgA, 'Team')
    expect(exposures()).toEqual([`${orgA}:Team`])
    expect(card()).toBe(`${orgA}:Team`)

    await switchTo(orgB)
    expect(exposures()).toEqual([`${orgA}:Team`])
    expect(card()).toBeUndefined()

    await answerPlan(orgB, 'Enterprise')
    expect(exposures()).toEqual([`${orgA}:Team`])
    expect(card()).toBeUndefined()
  })

  it.each(['Maker', 'Team'])('records the newly selected organization with its own plan (%s) once loaded', async (planB) => {
    await mountPlans()
    await answerPlan(orgA, 'Team')
    await switchTo(orgB)
    await answerPlan(orgB, planB)

    expect(exposures()).toEqual([`${orgA}:Team`, `${orgB}:${planB}`])
    expect(card()).toBe(`${orgB}:${planB}`)
  })

  it('ignores a plan answered after another organization was selected', async () => {
    await mountPlans()
    await answerPlan(orgA, 'Team')
    await switchTo(orgB)
    const orgC = `org-c-${testId}`
    await switchTo(orgC)
    await answerPlan(orgC, 'Maker')
    await answerPlan(orgB, 'Enterprise')

    expect(exposures()).toEqual([`${orgA}:Team`, `${orgC}:Maker`])
    expect(card()).toBe(`${orgC}:Maker`)
  })

  it('loads the selected organization when the switch happens during the first load', async () => {
    await mountPlans()
    await switchTo(orgB)
    await answerPlan(orgA, 'Team')
    expect(exposures()).toEqual([])

    await answerPlan(orgB, 'Maker')
    expect(exposures()).toEqual([`${orgB}:Maker`])
    expect(card()).toBe(`${orgB}:Maker`)
  })

  it('hides the card and records nothing when the plan is missing from the loaded catalog', async () => {
    await mountPlans()
    await answerPlan(orgA, 'Plan missing from catalog')

    expect(exposures()).toEqual([])
    expect(card()).toBeUndefined()
  })

  it('hides the modular add-ons card and skips exposure when the plan lookup fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.getCurrentPlanNameOrg.mockRejectedValue(new Error('plan lookup failed'))

    await mountPlans()

    expect(exposures()).toEqual([])
    expect(card()).toBeUndefined()
    consoleError.mockRestore()
  })

  it('hides the card when the lookup fails after the billing state of the same organization changed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mountPlans()
    await answerPlan(orgA, 'Team')
    expect(card()).toBe(`${orgA}:Team`)

    mocks.getCurrentPlanNameOrg.mockRejectedValue(new Error('plan lookup failed'))
    currentOrganization.value = { gid: orgA, paying: false }
    await flushUi()
    expect(card()).toBeUndefined()
  })

  it('renders the modular add-ons card for ?pricing_exp=modular_addons without recording an exposure', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    await mountPlans()
    await answerPlan(orgA, 'Team')

    expect(card()).toBe(`${orgA}:Team`)
    expect(exposures()).toEqual([])
  })

  /** Every lookup in call order, settled by hand. */
  function holdLookups() {
    const lookups: Array<{ orgId: string, resolve: (plan: string) => void, reject: (error: Error) => void }> = []
    mocks.getCurrentPlanNameOrg.mockImplementation(orgId => new Promise((resolve, reject) => {
      lookups.push({ orgId, resolve, reject })
    }))
    return lookups
  }

  it.each(['rejects', 'resolves with another plan'])('ignores an older lookup of the same organization that %s after the newer one', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mountPlans()
    await answerPlan(orgA, 'Team')

    const lookups = holdLookups()
    await switchTo(orgB)
    const older = lookups.filter(lookup => lookup.orgId === orgB)
    await switchTo(orgA)
    await switchTo(orgB)
    const newer = lookups.filter(lookup => lookup.orgId === orgB).slice(older.length)
    expect(older.length).toBeGreaterThan(0)
    expect(newer.length).toBeGreaterThan(0)

    newer.forEach(lookup => lookup.resolve('Maker'))
    await flushUi()
    expect(card()).toBe(`${orgB}:Maker`)

    older.forEach(lookup => outcome === 'rejects' ? lookup.reject(new Error('late failure')) : lookup.resolve('Enterprise'))
    await flushUi()
    expect(card()).toBe(`${orgB}:Maker`)
  })

  it.each([false, true])('loads the selected organization when the first lookup of the previous one fails (?oid link: %s)', async (oidLink) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    if (oidLink)
      routeState.query.oid = orgA
    const lookups = holdLookups()
    await mountPlans()
    await switchTo(orgB)

    lookups.filter(lookup => lookup.orgId === orgA).forEach(lookup => lookup.reject(new Error('plan lookup failed')))
    await flushUi()
    lookups.filter(lookup => lookup.orgId === orgB).forEach(lookup => lookup.resolve('Maker'))
    await flushUi()
    expect(card()).toBe(`${orgB}:Maker`)
  })
})
