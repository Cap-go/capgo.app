// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, onMounted, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  calculateCreditCost: vi.fn(),
  getCreditPricingSteps: vi.fn(),
  getCurrentPlanNameOrg: vi.fn(),
  getOrgExtraMau: vi.fn(),
  getOrgStorageUsage: vi.fn(),
  getOrgTerminalTimeUnit: vi.fn(),
  getPlans: vi.fn(),
  updateDashboard: vi.fn(),
  getPlanUsagePercent: vi.fn(),
  getUsageCreditDeductions: vi.fn(),
  routerPush: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

const currentOrganization = ref<{
  gid: string
  paying: boolean
  trial_left: number
  credit_available: number
  subscription_start: string
  subscription_end: string
  stats_updated_at?: string
  next_stats_update_at?: string
} | null>(null)

const useMainStore = defineStore('org-usage-unknown-reads-main', {
  state: () => ({
    dashboardOrgId: null as string | null,
    dashboard: [] as Array<{
      date: string
      mau?: number
      storage?: number
      storage_byte_hours?: number
      bandwidth?: number
      build_time_seconds?: number
      get?: number
    }>,
    plans: [] as Array<Record<string, unknown>>,
    bestPlan: 'Pro',
    user: { format_locale: 'en-US' as string | null },
  }),
  actions: {
    awaitInitialLoad: () => Promise.resolve(),
    updateDashboard: mocks.updateDashboard,
  },
})

const useOrganizationStore = defineStore('org-usage-unknown-reads-org', () => ({
  currentOrganization,
  awaitInitialLoad: () => Promise.resolve(),
}))

const useDisplayStore = () => ({ NavTitle: '' })

vi.mock('~/stores/main', () => ({ useMainStore }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore }))
vi.mock('~/stores/display', () => ({ useDisplayStore }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    showDialog: false,
    dialogOptions: null,
  }),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/settings/organization/usage', query: {} }),
  useRouter: () => ({ push: mocks.routerPush }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/services/console', () => ({
  calculateCreditCost: mocks.calculateCreditCost,
  getConsoleApiHost: () => 'https://api.capgo.app',
  getCreditPricingSteps: mocks.getCreditPricingSteps,
  getCurrentPlanNameOrg: mocks.getCurrentPlanNameOrg,
  getOrgStorageUsage: mocks.getOrgStorageUsage,
  getOrgTerminalTimeUnit: mocks.getOrgTerminalTimeUnit,
  getPlans: mocks.getPlans,
  getPlanUsagePercent: mocks.getPlanUsagePercent,
  getUsageCreditDeductions: mocks.getUsageCreditDeductions,
}))

vi.mock('~/services/enterpriseScale', async () => {
  const actual = await vi.importActual<typeof import('../src/services/enterpriseScale')>('../src/services/enterpriseScale')
  return {
    ...actual,
    getOrgExtraMau: mocks.getOrgExtraMau,
  }
})

vi.mock('~/components/CreditsCta.vue', () => ({
  default: defineComponent({
    name: 'CreditsCta',
    props: ['creditsOnly'],
    template: '<div data-stub="CreditsCta" />',
  }),
}))

vi.mock('~/components/PageHeader.vue', () => ({
  default: defineComponent({
    name: 'PageHeader',
    props: ['title', 'help', 'helpLabel', 'docsUrl'],
    template: '<div><slot /><slot name="actions" /></div>',
  }),
}))

vi.mock('~/components/PageLoader.vue', () => ({
  default: defineComponent({
    name: 'PageLoader',
    props: ['label'],
    template: '<div data-stub="PageLoader">{{ label }}</div>',
  }),
}))

const { default: UsagePage } = await import('../src/pages/settings/organization/Usage.vue')

const PLANS = [
  {
    id: 'plan-pro',
    name: 'Pro',
    mau: 250_000,
    storage: 100,
    bandwidth: 1000,
    build_time_unit: 36_000,
    terminal_time_unit: 3600,
    price_m: 84,
    price_y: 840,
    observe_events: 0,
  },
  {
    id: 'plan-enterprise',
    name: 'Enterprise',
    mau: 1_000_000,
    storage: 500,
    bandwidth: 5000,
    build_time_unit: 180_000,
    terminal_time_unit: 36_000,
    price_m: 239,
    price_y: 2390,
    observe_events: 600_000_000,
  },
]

let mounted: App | undefined
let container: HTMLDivElement

async function flush() {
  for (let turn = 0; turn < 20; turn++) {
    await Promise.resolve()
    await nextTick()
  }
}

function findCard(root: HTMLElement, title: string): HTMLElement {
  const cards = Array.from(root.querySelectorAll<HTMLElement>('.rounded-xl'))
  const match = cards.find((card) => {
    const labels = Array.from(card.querySelectorAll<HTMLElement>('.text-sm'))
    return labels.some(label => label.textContent?.trim() === title)
  })
  if (!match)
    throw new Error(`Card "${title}" not found in rendered usage page`)
  return match
}

async function mountUsage(options: {
  orgId: string
  dashboardOrgId?: string
  dashboard: Array<{
    date: string
    mau?: number
    storage?: number
    storage_byte_hours?: number
    bandwidth?: number
    build_time_seconds?: number
    get?: number
  }>
  bestPlan?: string
}) {
  currentOrganization.value = {
    gid: options.orgId,
    paying: true,
    trial_left: 0,
    credit_available: 0,
    subscription_start: '2026-11-01T00:00:00.000Z',
    subscription_end: '2026-12-01T00:00:00.000Z',
    stats_updated_at: '2026-11-20T10:00:00.000Z',
    next_stats_update_at: '2026-11-20T14:00:00.000Z',
  }

  const pinia = createPinia()
  setActivePinia(pinia)
  const main = useMainStore(pinia)
  main.dashboardOrgId = options.dashboardOrgId ?? options.orgId
  main.dashboard = options.dashboard
  main.plans = PLANS
  main.bestPlan = options.bestPlan ?? 'Pro'

  mounted = createApp(UsagePage)
  mounted.use(pinia)
  mounted.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: { en: messages },
  }))
  mounted.mount(container)
  await flush()
  return container
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-20T12:00:00.000Z'))
  vi.stubGlobal('onMounted', onMounted)
  vi.stubGlobal('useOrganizationStore', useOrganizationStore)
  vi.stubGlobal('useDisplayStore', useDisplayStore)

  mocks.getPlans.mockResolvedValue(PLANS)
  mocks.getCurrentPlanNameOrg.mockResolvedValue('Pro')
  mocks.getOrgExtraMau.mockResolvedValue(0)
  mocks.getPlanUsagePercent.mockResolvedValue({
    total_percent: 0,
    mau_percent: 0,
    bandwidth_percent: 0,
    storage_percent: 0,
    build_time_percent: 0,
  })
  mocks.getUsageCreditDeductions.mockResolvedValue([])
  mocks.getOrgStorageUsage.mockResolvedValue({ storage_byte_hours: 0, cycle_hours: 720 })
  mocks.getOrgTerminalTimeUnit.mockResolvedValue(0)
  mocks.getCreditPricingSteps.mockResolvedValue([])
  mocks.calculateCreditCost.mockResolvedValue({ total_cost: 0 })

  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('organization usage unknown billing reads', () => {
  it('recovers after a failed dashboard request when a new organization loads', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.updateDashboard.mockRejectedValueOnce(new Error('dashboard unavailable'))
      const root = await mountUsage({ orgId: 'org-a', dashboardOrgId: 'old', dashboard: [] })
      expect(mocks.toastError).toHaveBeenCalledOnce()
      expect(mocks.calculateCreditCost).not.toHaveBeenCalled()

      const main = useMainStore()
      currentOrganization.value = { ...currentOrganization.value!, gid: 'org-b' }
      main.dashboardOrgId = 'org-b'
      main.dashboard = [{ date: '2026-11-15', mau: 270000 }]
      await flush()
      expect(root.textContent).toContain('270,000')
      expect(mocks.calculateCreditCost).toHaveBeenCalledWith(expect.objectContaining({ org_id: 'org-b', mau: 20000 }))
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('waits for the matching dashboard on entry and after switching organizations', async () => {
    const root = await mountUsage({
      orgId: 'org-b',
      dashboardOrgId: 'org-a',
      dashboard: [{ date: '2026-11-15', mau: 900000 }],
    })
    expect(mocks.calculateCreditCost).not.toHaveBeenCalled()
    const main = useMainStore()
    main.dashboard = [{ date: '2026-11-15', mau: 260000 }]
    main.dashboardOrgId = 'org-b'
    await flush()
    expect(mocks.calculateCreditCost).toHaveBeenCalledWith(expect.objectContaining({ org_id: 'org-b', mau: 10000 }))
    expect(root.textContent).toContain('260,000')

    currentOrganization.value = { ...currentOrganization.value!, gid: 'org-c' }
    await flush()
    expect(root.textContent).not.toContain('260,000')
    expect(mocks.calculateCreditCost).toHaveBeenCalledOnce()
    main.dashboardOrgId = 'org-c'
    main.dashboard = [{ date: '2026-11-15', mau: 275000 }]
    await flush()
    expect(mocks.calculateCreditCost).toHaveBeenLastCalledWith(expect.objectContaining({ org_id: 'org-c', mau: 25000 }))
    expect(root.textContent).toContain('275,000')
  })

  it('starts independent reads while the plan catalog is pending and waits to estimate overage', async () => {
    mocks.getPlans.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(PLANS), 100)))
    const orgId = 'org-overlap'
    const root = await mountUsage({ orgId, dashboard: [] })

    expect(mocks.getPlans).toHaveBeenCalledOnce()
    expect(mocks.getCurrentPlanNameOrg).toHaveBeenCalledWith(orgId)
    expect(mocks.getPlanUsagePercent).toHaveBeenCalledWith(orgId)
    expect(mocks.getUsageCreditDeductions).toHaveBeenCalledWith(orgId, expect.any(String))
    expect(mocks.getOrgStorageUsage).toHaveBeenCalledWith(orgId)
    expect(mocks.getOrgTerminalTimeUnit).toHaveBeenCalledWith(orgId, '2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    expect(mocks.calculateCreditCost).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(100)
    await flush()
    expect(mocks.calculateCreditCost).toHaveBeenCalledOnce()
    expect(findCard(root, 'Plan').textContent).toContain('Pro')
  })

  it('shows Unknown for failed cycle-storage read without chart fallback and skips overage estimate', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.getCurrentPlanNameOrg.mockResolvedValue('Pro')
      mocks.getOrgStorageUsage.mockRejectedValueOnce(new Error('storage rpc failed'))

      const root = await mountUsage({
        orgId: 'org-storage-rejected',
        bestPlan: 'Pro',
        dashboard: [
          {
            date: '2026-11-15',
            mau: 5000,
            storage: 1_234_567_890,
            storage_byte_hours: 98_765_432_100,
            bandwidth: 0,
            build_time_seconds: 0,
            get: 0,
          },
        ],
      })

      expect(mocks.toastError).not.toHaveBeenCalled()
      expect(mocks.calculateCreditCost).not.toHaveBeenCalled()

      const planCard = findCard(root, 'Plan')
      const baseCard = findCard(root, 'Base')
      const creditsCard = findCard(root, 'Credits used in period')
      const totalCard = findCard(root, 'Total')
      const storageCard = findCard(root, 'Storage')

      expect(planCard.textContent).toContain('Pro')
      expect(baseCard.textContent).toContain('$84.00/Mo')
      expect(creditsCard.textContent).toContain('Unknown')
      expect(totalCard.textContent).toContain('Unknown')
      expect(storageCard.textContent).toContain('StorageUnknown')
      expect(storageCard.textContent).toContain('Used in periodUnknown')
      expect(storageCard.textContent).toContain('Included in plan72,000 GBh')
      expect(storageCard.textContent).not.toContain('Used in period0 GBh')
      expect(storageCard.textContent).not.toContain('%')
      expect(storageCard.textContent).not.toContain('91.98')
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('shows Unknown when cycle-storage RPC returns null and skips overage estimate', async () => {
    mocks.getCurrentPlanNameOrg.mockResolvedValue('Pro')
    mocks.getOrgStorageUsage.mockResolvedValueOnce(null)

    const root = await mountUsage({
      orgId: 'org-storage-null',
      bestPlan: 'Pro',
      dashboard: [
        {
          date: '2026-11-15',
          mau: 5000,
          storage: 1_234_567_890,
          storage_byte_hours: 98_765_432_100,
          bandwidth: 0,
          build_time_seconds: 0,
          get: 0,
        },
      ],
    })

    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.calculateCreditCost).not.toHaveBeenCalled()

    const creditsCard = findCard(root, 'Credits used in period')
    const totalCard = findCard(root, 'Total')
    const storageCard = findCard(root, 'Storage')

    expect(creditsCard.textContent).toContain('Unknown')
    expect(totalCard.textContent).toContain('Unknown')
    expect(storageCard.textContent).toContain('StorageUnknown')
    expect(storageCard.textContent).toContain('Used in periodUnknown')
    expect(storageCard.textContent).toContain('Included in plan72,000 GBh')
    expect(storageCard.textContent).not.toContain('Used in period0 GBh')
    expect(storageCard.textContent).not.toContain('%')
  })

  it('shows Unknown for failed Enterprise extra-MAU read and skips overage estimate', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.getCurrentPlanNameOrg.mockResolvedValue('Enterprise')
      mocks.getOrgExtraMau.mockRejectedValueOnce(new Error('extra mau read failed'))
      mocks.getOrgStorageUsage.mockResolvedValueOnce({ storage_byte_hours: 1073741824 * 10, cycle_hours: 720 })

      const root = await mountUsage({
        orgId: 'org-extra-mau-rejected',
        bestPlan: 'Enterprise',
        dashboard: [
          {
            date: '2026-11-15',
            mau: 1_500_000,
            storage: 0,
            storage_byte_hours: 0,
            bandwidth: 0,
            build_time_seconds: 0,
            get: 0,
          },
        ],
      })

      expect(mocks.toastError).not.toHaveBeenCalled()
      expect(mocks.calculateCreditCost).not.toHaveBeenCalled()

      const planCard = findCard(root, 'Plan')
      const baseCard = findCard(root, 'Base')
      const creditsCard = findCard(root, 'Credits used in period')
      const totalCard = findCard(root, 'Total')
      const mauCard = findCard(root, 'Monthly active users')

      expect(planCard.textContent).toContain('Unknown')
      expect(planCard.textContent).not.toContain('Enterprise')
      expect(baseCard.textContent).toContain('Unknown')
      expect(baseCard.textContent).not.toContain('$239')
      expect(creditsCard.textContent).toContain('Unknown')
      expect(totalCard.textContent).toContain('Unknown')
      expect(mauCard.textContent).toContain('Unknown')
      expect(mauCard.textContent).toContain('1,500,000')
      expect(mauCard.textContent).not.toContain('1,000,000')
      expect(mauCard.textContent).not.toContain('%')
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('keeps total price Unknown on failed Enterprise extra-MAU read even with recorded credit deductions', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.getCurrentPlanNameOrg.mockResolvedValue('Enterprise')
      mocks.getOrgExtraMau.mockRejectedValueOnce(new Error('extra mau read failed'))
      mocks.getOrgStorageUsage.mockResolvedValueOnce({ storage_byte_hours: 1073741824 * 10, cycle_hours: 720 })
      mocks.getUsageCreditDeductions.mockResolvedValueOnce([
        {
          amount: -12.5,
          billing_cycle_start: '2026-11-01T00:00:00.000Z',
          billing_cycle_end: '2026-12-01T00:00:00.000Z',
          occurred_at: '2026-11-15T00:00:00.000Z',
        },
      ])

      const root = await mountUsage({
        orgId: 'org-extra-mau-deductions',
        bestPlan: 'Enterprise',
        dashboard: [
          {
            date: '2026-11-15',
            mau: 1_500_000,
            storage: 0,
            storage_byte_hours: 0,
            bandwidth: 0,
            build_time_seconds: 0,
            get: 0,
          },
        ],
      })

      expect(mocks.toastError).not.toHaveBeenCalled()
      expect(mocks.calculateCreditCost).not.toHaveBeenCalled()

      const planCard = findCard(root, 'Plan')
      const baseCard = findCard(root, 'Base')
      const creditsCard = findCard(root, 'Credits used in period')
      const totalCard = findCard(root, 'Total')

      expect(planCard.textContent).toContain('Unknown')
      expect(baseCard.textContent).toContain('Unknown')
      expect(creditsCard.textContent).toContain('$12.50')
      expect(totalCard.textContent).toContain('Unknown')
      expect(totalCard.textContent).not.toContain('$251.50')
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('keeps successful zero Enterprise extra-MAU and zero cycle-storage reads as 0 and builds overage estimate', async () => {
    mocks.getCurrentPlanNameOrg.mockResolvedValue('Enterprise')
    mocks.getOrgExtraMau.mockResolvedValueOnce(0)
    mocks.getOrgStorageUsage.mockResolvedValueOnce({ storage_byte_hours: 0, cycle_hours: 720 })
    mocks.calculateCreditCost.mockResolvedValueOnce({ total_cost: 25 })

    const root = await mountUsage({
      orgId: 'org-enterprise-zero',
      bestPlan: 'Enterprise',
      dashboard: [
        {
          date: '2026-11-15',
          mau: 1_500_000,
          storage: 0,
          storage_byte_hours: 0,
          bandwidth: 0,
          build_time_seconds: 0,
          get: 0,
        },
      ],
    })

    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.calculateCreditCost).toHaveBeenCalledTimes(1)
    expect(mocks.calculateCreditCost).toHaveBeenCalledWith(expect.objectContaining({
      org_id: 'org-enterprise-zero',
      storage: 0,
      included: expect.objectContaining({
        mau: 1_000_000,
      }),
    }))

    const planCard = findCard(root, 'Plan')
    const baseCard = findCard(root, 'Base')
    const creditsCard = findCard(root, 'Credits used in period')
    const totalCard = findCard(root, 'Total')
    const mauCard = findCard(root, 'Monthly active users')
    const storageCard = findCard(root, 'Storage')

    expect(planCard.textContent).toContain('Enterprise')
    expect(baseCard.textContent).toContain('$239.00/Mo')
    expect(creditsCard.textContent).toContain('$25.00')
    expect(totalCard.textContent).toContain('$264.00')
    expect(mauCard.textContent).toContain('1,000,000')
    expect(mauCard.textContent).toContain('150%')
    expect(storageCard.textContent).toContain('Used in period0 GBh')
    expect(storageCard.textContent).toContain('0%')
  })

  it('does not call getOrgExtraMau for non-Enterprise plans and keeps extraMau at 0', async () => {
    mocks.getCurrentPlanNameOrg.mockResolvedValue('Pro')
    mocks.getOrgStorageUsage.mockResolvedValueOnce({ storage_byte_hours: 1073741824 * 720, cycle_hours: 720 })
    mocks.calculateCreditCost.mockResolvedValueOnce({ total_cost: 10 })

    const root = await mountUsage({
      orgId: 'org-pro-plan',
      bestPlan: 'Pro',
      dashboard: [
        {
          date: '2026-11-15',
          mau: 100_000,
          storage: 0,
          storage_byte_hours: 0,
          bandwidth: 0,
          build_time_seconds: 0,
          get: 0,
        },
      ],
    })

    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.getOrgExtraMau).not.toHaveBeenCalled()
    expect(mocks.calculateCreditCost).toHaveBeenCalledTimes(1)
    expect(mocks.calculateCreditCost).toHaveBeenCalledWith(expect.objectContaining({
      org_id: 'org-pro-plan',
      included: expect.objectContaining({
        mau: 250_000,
      }),
    }))

    const planCard = findCard(root, 'Plan')
    const baseCard = findCard(root, 'Base')
    const totalCard = findCard(root, 'Total')

    expect(planCard.textContent).toContain('Pro')
    expect(baseCard.textContent).toContain('$84.00/Mo')
    expect(totalCard.textContent).toContain('$94.00')
  })
})
