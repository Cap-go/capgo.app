import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useDashboardAppsStore } from '../src/stores/dashboardApps'

const mocks = vi.hoisted(() => ({
  organization: {
    currentOrganization: { gid: 'org-many-apps' },
    dedupFetchOrganizations: vi.fn(async () => undefined),
    awaitInitialLoad: vi.fn(async (): Promise<void> => undefined),
    getFreshOrgApps: vi.fn((_orgId: string, _maxAgeMs?: number): { app_id: string, name: string | null }[] | undefined => undefined),
  },
  eq: vi.fn(),
  setAppNameResolver: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: () => ({ select: () => ({
      eq: (...filters: unknown[]) => ({
        order: () => ({
          abortSignal() { return this },
          range: async (from: number, to: number) => {
            const response = await mocks.eq(...filters)
            return { ...response, data: response.data?.slice(from, to + 1) ?? null }
          },
        }),
      }),
    }) }),
  }),
}))
vi.mock('../src/stores/organization', () => ({ useOrganizationStore: () => mocks.organization }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({ setAppNameResolver: mocks.setAppNameResolver }) }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.eq.mockReset()
  mocks.organization.currentOrganization = { gid: 'org-many-apps' }
  mocks.eq.mockResolvedValue({
    data: Array.from({ length: 999 }, (_, index) => ({ app_id: `com.example.app${index}`, name: `App ${index}` })),
    error: null,
  })
  setActivePinia(createPinia())
})

describe('global dashboard shared app loading', () => {
  it('loads the selected organization without waiting for the all-organization app index', async () => {
    let releaseIndex!: () => void
    mocks.organization.awaitInitialLoad.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseIndex = resolve }))
    const store = useDashboardAppsStore()
    const request = store.fetchApps()
    try {
      await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledTimes(1))
      expect(store.apps).toHaveLength(999)
    }
    finally {
      releaseIndex?.()
      await request
    }
  })

  it.each([false, true])('shares a fresh query after an older read (forced: %s)', async (force) => {
    const first = Promise.withResolvers<unknown>()
    mocks.eq.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ data: [{ app_id: 'com.example.new', name: 'New' }], error: null })
    const store = useDashboardAppsStore()
    const ordinary = store.fetchApps(force)
    await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledOnce())
    const forced = [store.fetchApps(true), store.fetchApps(true)]
    await Promise.resolve()
    expect(mocks.eq).toHaveBeenCalledOnce()
    first.resolve({ data: [], error: null })
    expect(await Promise.all([ordinary, ...forced])).toEqual([true, true, true])
    expect(mocks.eq).toHaveBeenCalledTimes(2)
    expect(store.appIds).toEqual(['com.example.new'])
  })

  it('releases a forced refresh when the ordinary query stalls and ignores late rows', async () => {
    vi.useFakeTimers()
    try {
      const first = Promise.withResolvers<unknown>()
      mocks.eq.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ data: [{ app_id: 'com.example.new', name: 'New' }], error: null })
      const store = useDashboardAppsStore()
      const ordinary = store.fetchApps()
      await vi.advanceTimersByTimeAsync(0)
      const forced = store.fetchApps(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(mocks.eq).toHaveBeenCalledTimes(2)
      expect(await ordinary).toBe(true)
      expect(await forced).toBe(true)
      first.resolve({ data: [], error: null })
      await vi.advanceTimersByTimeAsync(0)
      expect(store.appIds).toEqual(['com.example.new'])
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each([1, 2])('keeps the original read usable after %i failed forced loads', async (count) => {
    vi.useFakeTimers()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const first = Promise.withResolvers<unknown>()
      mocks.eq.mockReturnValueOnce(first.promise)
      if (count === 2)
        mocks.eq.mockReturnValueOnce(new Promise(() => {}))
      mocks.eq.mockRejectedValueOnce(new Error('Unavailable'))
      const store = useDashboardAppsStore()
      const ordinary = store.fetchApps()
      await vi.advanceTimersByTimeAsync(0)
      const forced = store.fetchApps(true)
      await vi.advanceTimersByTimeAsync(1000)
      if (count === 2) {
        const latest = store.fetchApps(true)
        await vi.advanceTimersByTimeAsync(1000)
        expect(await latest).toBe(false)
      }
      expect(await forced).toBe(false)
      first.resolve({ data: [{ app_id: 'com.example.original', name: 'Original' }], error: null })
      expect(await ordinary).toBe(true)
      expect(store.appIds).toEqual(['com.example.original'])
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      log.mockRestore()
      vi.useRealTimers()
    }
  })

  it('allows a progressing paginated catalog to exceed the chart timeout', async () => {
    vi.useFakeTimers()
    try {
      const data = Array.from({ length: 1001 }, (_, i) => ({ app_id: String(i), name: null }))
      mocks.eq.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 160_000))
        return { data, error: null }
      })
      const store = useDashboardAppsStore()
      const result = store.fetchApps()
      await vi.advanceTimersByTimeAsync(320_000)
      expect(await result).toBe(true)
      expect(store.apps).toHaveLength(1001)
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('abandons a queued forced query when the organization changes', async () => {
    const first = Promise.withResolvers<unknown>()
    mocks.eq.mockReturnValueOnce(first.promise)
    const store = useDashboardAppsStore()
    const ordinary = store.fetchApps()
    await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledOnce())
    const forced = store.fetchApps(true)
    await Promise.resolve()
    mocks.organization.currentOrganization = { gid: 'org-next' }
    first.resolve({ data: [], error: null })
    expect(await Promise.all([ordinary, forced])).toEqual([false, false])
    expect(mocks.eq).toHaveBeenCalledOnce()
  })

  it('shares one forced app load across cards mounting for the same organization', async () => {
    const store = useDashboardAppsStore()
    await Promise.all(Array.from({ length: 4 }, () => store.fetchApps(true)))

    expect(mocks.eq).toHaveBeenCalledTimes(1)
    expect(store.apps).toHaveLength(999)
    expect(store.isLoaded).toBe(true)
    expect(store.isLoading).toBe(false)

    await store.fetchApps()
    expect(mocks.eq).toHaveBeenCalledTimes(1)
    await store.fetchApps(true)
    expect(mocks.eq).toHaveBeenCalledTimes(2)
  })

  it('reuses the loaded catalog when cards mount at different times', async () => {
    const store = useDashboardAppsStore()
    for (let cardIndex = 0; cardIndex < 4; cardIndex++)
      await store.fetchApps()

    expect(mocks.eq).toHaveBeenCalledTimes(1)
    expect(store.appIds).toHaveLength(999)
  })

  it('does not wait for or publish a previous organization when switching during a load', async () => {
    let resolvePrevious!: (value: unknown) => void
    mocks.eq.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePrevious = resolve
    }))
    const store = useDashboardAppsStore()
    const previous = store.fetchApps(true)
    await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledTimes(1))

    mocks.organization.currentOrganization = { gid: 'org-next' }
    mocks.eq.mockResolvedValueOnce({ data: [{ app_id: 'com.example.next', name: 'Next' }], error: null })
    const next = store.fetchApps(true)
    await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledTimes(2))
    await next
    expect(store.appIds).toEqual(['com.example.next'])

    resolvePrevious({ data: [{ app_id: 'com.example.previous', name: 'Previous' }], error: null })
    await previous
    expect(store.currentOrgId).toBe('org-next')
    expect(store.appIds).toEqual(['com.example.next'])
  })

  it('loads the complete selected catalog beyond the PostgREST row limit', async () => {
    mocks.eq.mockResolvedValue({
      data: Array.from({ length: 1200 }, (_, index) => ({ app_id: `com.example.large${index}`, name: `App ${index}` })),
      error: null,
    })
    const store = useDashboardAppsStore()
    await store.fetchApps()

    expect(store.apps).toHaveLength(1200)
    expect(mocks.eq).toHaveBeenCalledTimes(2)
  })

  it('retains a successful catalog when a background refresh fails', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const store = useDashboardAppsStore()
      expect(await store.fetchApps()).toBe(true)
      const previous = store.apps
      mocks.eq.mockResolvedValueOnce({ data: null, error: { message: 'Temporary failure' } })
      expect(await store.fetchApps(true)).toBe(false)

      expect(store.apps).toBe(previous)
      expect(store.isLoaded).toBe(true)
      expect(store.isLoading).toBe(false)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('invalidates pending responses on reset without clearing a newer load', async () => {
    let resolvePrevious!: (value: unknown) => void
    let resolveNext!: (value: unknown) => void
    mocks.eq
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePrevious = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNext = resolve }))
    const store = useDashboardAppsStore()
    const previous = store.fetchApps(true)
    await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledTimes(1))

    store.reset()
    const next = store.fetchApps(true)
    await vi.waitFor(() => expect(mocks.eq).toHaveBeenCalledTimes(2))
    resolvePrevious({ data: [{ app_id: 'com.example.previous', name: 'Previous' }], error: null })
    await previous
    expect(store.apps).toEqual([])
    expect(store.isLoading).toBe(true)

    resolveNext({ data: [{ app_id: 'com.example.next', name: 'Next' }], error: null })
    await next
    expect(store.appIds).toEqual(['com.example.next'])
    expect(store.isLoading).toBe(false)
    expect(mocks.setAppNameResolver).toHaveBeenCalledTimes(1)
  })

  it('retries a returned query error instead of caching it as an empty organization', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.eq.mockResolvedValueOnce({ data: null, error: { message: 'Temporary failure' } })
      const store = useDashboardAppsStore()
      await store.fetchApps()

      expect(store.isLoaded).toBe(false)
      expect(store.isLoading).toBe(false)
      await store.fetchApps()
      expect(mocks.eq).toHaveBeenCalledTimes(2)
      expect(store.isLoaded).toBe(true)
      expect(store.apps).toHaveLength(999)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('reuses the organization store catalog instead of querying the apps table', async () => {
    mocks.organization.getFreshOrgApps.mockReturnValueOnce([
      { app_id: 'com.example.b', name: 'B' },
      { app_id: 'com.example.a', name: null },
    ])
    const store = useDashboardAppsStore()
    await store.fetchApps()

    expect(mocks.eq).not.toHaveBeenCalled()
    expect(mocks.organization.getFreshOrgApps).toHaveBeenCalledWith('org-many-apps', 5 * 60_000)
    expect(store.appIds).toEqual(['com.example.a', 'com.example.b'])
    expect(store.appNames).toEqual({ 'com.example.a': 'com.example.a', 'com.example.b': 'B' })
    expect(store.isLoaded).toBe(true)
  })

  it('still queries the apps table on a forced refresh', async () => {
    mocks.organization.getFreshOrgApps.mockReturnValue([{ app_id: 'com.example.cached', name: 'Cached' }])
    const store = useDashboardAppsStore()
    await store.fetchApps(true)

    expect(mocks.eq).toHaveBeenCalledTimes(1)
    expect(store.apps).toHaveLength(999)
    mocks.organization.getFreshOrgApps.mockReturnValue(undefined)
  })
})
