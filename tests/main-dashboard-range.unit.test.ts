import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, isReactive } from 'vue'

const mockFindBestPlan = vi.fn()
const mockGetCurrentPlanNameOrg = vi.fn()
const mockGetPlans = vi.fn()
const mockGetOrgExtraMau = vi.fn()
const mockGetAllDashboard = vi.fn()
const mockIsPlatformAdmin = vi.fn()
const mockNormalizeDashboardDateRange = vi.fn()
const mockSetWebsitePaidUserCookie = vi.fn()

vi.mock('../src/services/posthog.ts', () => ({
  reset: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  findBestPlan: mockFindBestPlan,
  getAllDashboard: mockGetAllDashboard,
  getCurrentPlanNameOrg: mockGetCurrentPlanNameOrg,
  getPlans: mockGetPlans,
  getLocalConfig: () => ({ apiHost: 'https://supabase.capgo.test' }),
  isPlatformAdmin: mockIsPlatformAdmin,
  normalizeDashboardDateRange: mockNormalizeDashboardDateRange,
  clearSpoof: vi.fn(),
  useConsole: () => ({
    auth: {
      onAuthStateChange: vi.fn(() => ({
        data: {
          subscription: {
            unsubscribe: vi.fn(),
          },
        },
      })),
      signOut: vi.fn(),
    },
  }),
}))

vi.mock('~/services/enterpriseScale', () => ({
  getOrgExtraMau: mockGetOrgExtraMau,
}))

vi.mock('~/services/websiteAuthCookie', () => ({
  setWebsitePaidUserCookie: mockSetWebsitePaidUserCookie,
}))

function createGlobalDashboard() {
  return Array.from({ length: 30 }, (_, index) => ({
    bandwidth: index,
    build_time_unit: index,
    date: `2026-04-${String(index + 1).padStart(2, '0')}`,
    get: index,
    mau: index,
    storage: index,
    // 2 GiB stored for every hour of the day.
    storage_byte_hours: 2 * 1024 ** 3 * 24,
  }))
}

describe('main store dashboard range normalization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-21T12:00:00.000Z'))
    setActivePinia(createPinia())

    const global = createGlobalDashboard()
    global[28] = {
      ...global[28],
      get: 2220,
      mau: 111,
    }
    global[29] = {
      ...global[29],
      get: 9990,
      mau: 999,
    }

    mockNormalizeDashboardDateRange.mockReturnValue({
      end: '2026-04-22T00:00:00.000Z',
      start: '2026-03-23T00:00:00.000Z',
    })
    mockGetAllDashboard.mockResolvedValue({
      byApp: [],
      global,
    })
    mockFindBestPlan.mockResolvedValue('team')
    mockGetOrgExtraMau.mockResolvedValue(0)
    mockIsPlatformAdmin.mockResolvedValue(false)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('uses the normalized range when selecting the current dashboard bucket', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    await store.updateDashboard('org-123')

    expect(mockNormalizeDashboardDateRange).toHaveBeenCalledWith(undefined, undefined)
    expect(mockGetAllDashboard).toHaveBeenCalledWith(
      'org-123',
      '2026-03-23T00:00:00.000Z',
      '2026-04-22T00:00:00.000Z',
    )
    expect(store.totalDevices).toBe(111)
    expect(store.totalDownload).toBe(2220)
  })

  it('feeds the GB-hour average of the range to the plan suggestion', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    await store.updateDashboard('org-123')

    // 30 days of 2 GiB stored all day over a 30 day range average to 2 GiB.
    expect(store.totalStats.storage).toBe(2 * 1024 ** 3)
    expect(mockFindBestPlan).toHaveBeenCalledWith(expect.objectContaining({ storage: 2 * 1024 ** 3 }))
  })

  it.each([false, true])('sizes the plan suggestion at the given pace (failed Apps prefetch: %s)', async (failedPrefetch) => {
    // Ten days of 100 MAU and 600 build seconds: five before the cycle, five in it.
    mockGetAllDashboard.mockResolvedValueOnce({
      byApp: [],
      global: Array.from({ length: 10 }, (_, index) => ({
        bandwidth: 0,
        build_time_seconds: 600,
        date: `2026-04-${String(index + 1).padStart(2, '0')}`,
        get: 0,
        mau: 100,
        storage: 0,
        storage_byte_hours: 0,
      })),
    })
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    if (failedPrefetch)
      store.pendingPlans = { background: true, promise: Promise.resolve([]) }

    // MAU is at its limit and gets projected; build time is at 30% and stays as is.
    mockGetCurrentPlanNameOrg.mockResolvedValueOnce('Solo')
    mockGetPlans.mockResolvedValueOnce([{ name: 'Solo', mau: 500, build_time_unit: 10_000 }])

    await store.updateDashboard('org-trial-pace', undefined, undefined, { cycleStart: '2026-04-06T09:30:00Z', paceFactor: 4 })

    expect(mockGetCurrentPlanNameOrg).toHaveBeenCalledWith('org-trial-pace')
    expect(mockFindBestPlan).toHaveBeenCalledWith({ mau: 500 * 4, storage: 0, build_time_unit: 3000 })
  })

  it('counts extra MAU in the plan limit, like the backend', async () => {
    mockGetAllDashboard.mockResolvedValueOnce({
      byApp: [],
      global: [{ bandwidth: 0, build_time_seconds: 0, date: '2026-04-20', get: 0, mau: 1600, storage: 0, storage_byte_hours: 0 }],
    })
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    // 1,600 MAU is 80% of the 2,000 MAU plan but only 16% of 2,000 + 8,000 extra MAU.
    mockGetCurrentPlanNameOrg.mockResolvedValueOnce('Solo')
    mockGetPlans.mockResolvedValueOnce([{ name: 'Solo', mau: 2000, build_time_unit: 10_000 }])
    mockGetOrgExtraMau.mockResolvedValueOnce(8000)

    await store.updateDashboard('org-trial-extra-mau', undefined, undefined, { cycleStart: null, paceFactor: 4 })

    expect(mockFindBestPlan).toHaveBeenCalledWith(expect.objectContaining({ mau: 1600 }))
  })

  it('does not project usage when the current plan limits cannot be loaded', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    mockGetCurrentPlanNameOrg.mockRejectedValueOnce(new Error('offline'))

    await store.updateDashboard('org-trial-no-plan', undefined, undefined, { cycleStart: null, paceFactor: 4 })

    expect(mockFindBestPlan).toHaveBeenCalledWith(expect.objectContaining({ mau: store.totalStats.mau }))
  })

  it('does not load plan limits for an org that is not in a trial', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    await store.updateDashboard('org-paying', undefined, undefined, { cycleStart: null, paceFactor: 1 })

    expect(mockGetCurrentPlanNameOrg).not.toHaveBeenCalled()
    expect(mockGetPlans).not.toHaveBeenCalled()
  })

  it('does not reuse a pending request sized for other billing inputs', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    await Promise.all([
      store.updateDashboard('org-trial-to-paying', undefined, undefined, { cycleStart: null, paceFactor: 4 }),
      store.updateDashboard('org-trial-to-paying', undefined, undefined, { cycleStart: null, paceFactor: 1 }),
      store.updateDashboard('org-trial-to-paying', undefined, undefined, { cycleStart: null, paceFactor: 1 }),
    ])

    // The paying request is fetched on its own (the third call reuses it), and
    // only it publishes a plan: the trial-sized request is superseded.
    expect(mockGetAllDashboard).toHaveBeenCalledTimes(2)
    expect(mockFindBestPlan).toHaveBeenCalledTimes(1)
    expect(mockFindBestPlan).toHaveBeenCalledWith(expect.objectContaining({ mau: store.totalStats.mau }))
  })

  it('counts every day of the range when the cycle start is unknown', async () => {
    const { planUsageInCycle } = await import('../src/stores/main.ts')
    const days = [
      { date: '2026-04-01', mau: 10, build_time_seconds: 60 },
      { date: '2026-04-02', mau: 20, build_time_seconds: 120 },
    ]
    expect(planUsageInCycle(days, null)).toEqual({ mau: 30, build_time_seconds: 180 })
    expect(planUsageInCycle(days, 'not a date')).toEqual({ mau: 30, build_time_seconds: 180 })
    expect(planUsageInCycle(days, '2026-04-02T00:00:00Z')).toEqual({ mau: 20, build_time_seconds: 120 })
  })

  it('coalesces concurrent global dashboard statistics requests but still allows a later refresh', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    await Promise.all(Array.from({ length: 3 }, () => store.updateDashboard('org-many-apps')))

    expect(mockGetAllDashboard).toHaveBeenCalledTimes(1)
    expect(mockFindBestPlan).toHaveBeenCalledTimes(1)
    await store.updateDashboard('org-many-apps')
    expect(mockGetAllDashboard).toHaveBeenCalledTimes(2)
  })

  it('updates computed app usage on snapshot replacement without proxying daily rows', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    const appId = 'com.example.app'
    const mau = computed(() => store.filterDashboard(appId).reduce((sum, day) => sum + day.mau, 0))
    const global = createGlobalDashboard()
    const byApp = [
      { ...global[0], app_id: appId, mau: 2 },
      { ...global[1], app_id: appId, mau: 3 },
      { ...global[1], app_id: 'com.example.other', mau: 7 },
    ]
    mockGetAllDashboard.mockResolvedValueOnce({ global, byApp })
    expect(mau.value).toBe(0)
    await store.updateDashboard('org-apps')
    expect(isReactive(store.dashboardByapp)).toBe(false)
    expect(isReactive(store.dashboardByapp[0])).toBe(false)
    expect(mau.value).toBe(5)

    mockGetAllDashboard.mockRejectedValueOnce(new Error('offline'))
    await expect(store.updateDashboard('org-apps')).rejects.toThrow('offline')
    expect(mau.value).toBe(5)

    mockGetAllDashboard.mockResolvedValueOnce({ global, byApp: [{ ...byApp[0], mau: 11 }] })
    await store.updateDashboard('org-apps')
    expect(mau.value).toBe(11)
    await store.updateDashboard('org-empty')
    expect(mau.value).toBe(0)
  })

  it('ignores global dashboard statistics that arrive after an organization switch', async () => {
    let resolvePrevious!: (value: unknown) => void
    mockGetAllDashboard.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePrevious = resolve
    }))
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    const previous = store.updateDashboard('org-previous')
    const freshDashboard = { global: createGlobalDashboard(), byApp: [{ app_id: 'com.example.next' }] }
    mockGetAllDashboard.mockResolvedValueOnce(freshDashboard)
    await store.updateDashboard('org-next')

    resolvePrevious({ global: [], byApp: [{ app_id: 'com.example.previous' }] })
    await previous
    expect(store.dashboard).toEqual(freshDashboard.global)
    expect(store.dashboardByapp).toEqual(freshDashboard.byApp)
    expect(mockFindBestPlan).toHaveBeenCalledTimes(1)
  })

  it('does not coalesce different ranges or publish the older range', async () => {
    let resolvePrevious!: (value: unknown) => void
    mockGetAllDashboard.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePrevious = resolve
    }))
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    const previous = store.updateDashboard('org-many-apps')
    mockNormalizeDashboardDateRange.mockReturnValueOnce({ start: '2026-04-01T00:00:00.000Z', end: '2026-04-22T00:00:00.000Z' })
    const freshDashboard = { global: createGlobalDashboard(), byApp: [{ app_id: 'com.example.next' }] }
    mockGetAllDashboard.mockResolvedValueOnce(freshDashboard)
    await store.updateDashboard('org-many-apps', '2026-04-01', '2026-04-22')

    expect(mockGetAllDashboard).toHaveBeenCalledTimes(2)
    resolvePrevious({ global: [], byApp: [] })
    await previous
    expect(store.dashboardByapp).toEqual(freshDashboard.byApp)
  })

  it('does not reuse or publish requests from a previous authentication session', async () => {
    let resolvePrevious!: (value: unknown) => void
    mockGetAllDashboard.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePrevious = resolve
    }))
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    const previous = store.updateDashboard('org-many-apps')
    store.auth = { id: 'next-session' } as any
    await store.updateDashboard('org-many-apps')

    expect(mockGetAllDashboard).toHaveBeenCalledTimes(2)
    resolvePrevious({ global: [], byApp: [] })
    await previous
    expect(store.dashboard).not.toEqual([])
    expect(mockFindBestPlan).toHaveBeenCalledTimes(1)
  })

  it('does not overwrite a new organization with a delayed plan lookup', async () => {
    let resolvePreviousPlan!: (value: string) => void
    mockFindBestPlan.mockImplementationOnce(() => new Promise<string>((resolve) => {
      resolvePreviousPlan = resolve
    }))
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    const previous = store.updateDashboard('org-previous')
    await vi.waitFor(() => expect(mockFindBestPlan).toHaveBeenCalledTimes(1))
    mockFindBestPlan.mockResolvedValueOnce('next-plan')
    await store.updateDashboard('org-next')

    resolvePreviousPlan('previous-plan')
    await previous
    expect(store.bestPlan).toBe('next-plan')
    expect(store.dashboardPlanOrgId).toBe('org-next')
  })

  it('keeps metrics ready but clears a previous organization plan when the plan suggestion fails', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    await store.updateDashboard('org-previous')
    expect(store.bestPlan).toBe('team')

    mockFindBestPlan.mockRejectedValueOnce(new Error('Recommendation unavailable'))
    await expect(store.updateDashboard('org-next')).rejects.toThrow('Recommendation unavailable')

    expect(store.dashboardOrgId).toBe('org-next')
    expect(store.dashboard).toHaveLength(30)
    expect(store.bestPlan).toBe('')
    expect(store.dashboardPlanOrgId).toBeNull()

    await store.updateDashboard('org-next')
    expect(store.bestPlan).toBe('team')
    expect(store.dashboardPlanOrgId).toBe('org-next')
  })

  it('shares and caches the platform-admin lookup until an explicit refresh', async () => {
    mockIsPlatformAdmin.mockResolvedValue(true)
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    store.auth = { id: 'admin-123' } as any

    const [first, second] = await Promise.all([
      store.resolvePlatformAdminStatus(),
      store.resolvePlatformAdminStatus(),
    ])

    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(mockIsPlatformAdmin).toHaveBeenCalledOnce()
    expect(store.isAdmin).toBe(true)
    expect(mockSetWebsitePaidUserCookie).toHaveBeenCalledWith(true)

    await store.resolvePlatformAdminStatus()
    expect(mockIsPlatformAdmin).toHaveBeenCalledOnce()

    mockIsPlatformAdmin.mockResolvedValue(false)
    await store.refreshPlatformAdminStatus()
    expect(mockIsPlatformAdmin).toHaveBeenCalledTimes(2)
    expect(store.isAdmin).toBe(false)
  })

  it('retries a failed platform-admin lookup on the next navigation', async () => {
    mockIsPlatformAdmin
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce(true)
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    store.auth = { id: 'admin-123' } as any

    await expect(store.resolvePlatformAdminStatus()).rejects.toThrow('temporary failure')
    await expect(store.resolvePlatformAdminStatus()).resolves.toBe(true)

    expect(mockIsPlatformAdmin).toHaveBeenCalledTimes(2)
    expect(store.isAdmin).toBe(true)
  })

  it('discards an in-flight platform-admin lookup after invalidation', async () => {
    let resolveStale!: (status: boolean) => void
    let resolveFresh!: (status: boolean) => void
    const staleResponse = new Promise<boolean>((resolve) => {
      resolveStale = resolve
    })
    const freshResponse = new Promise<boolean>((resolve) => {
      resolveFresh = resolve
    })
    mockIsPlatformAdmin
      .mockReturnValueOnce(staleResponse)
      .mockReturnValueOnce(freshResponse)

    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    store.auth = { id: 'admin-123' } as any

    const staleLookup = store.resolvePlatformAdminStatus()
    store.invalidatePlatformAdminStatus()
    const freshLookup = store.resolvePlatformAdminStatus()

    expect(mockIsPlatformAdmin).toHaveBeenCalledTimes(2)

    resolveFresh(true)
    await expect(freshLookup).resolves.toBe(true)
    expect(store.isAdmin).toBe(true)

    resolveStale(false)
    await expect(staleLookup).resolves.toBe(false)
    expect(store.isAdmin).toBe(true)

    await expect(store.resolvePlatformAdminStatus()).resolves.toBe(true)
    expect(mockIsPlatformAdmin).toHaveBeenCalledTimes(2)
  })
})
