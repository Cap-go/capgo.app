import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockFindBestPlan = vi.fn()
const mockGetAllDashboard = vi.fn()
const mockNormalizeDashboardDateRange = vi.fn()
const mockSignOut = vi.fn()

vi.mock('../src/services/posthog.ts', () => ({
  reset: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  findBestPlan: mockFindBestPlan,
  getAllDashboard: mockGetAllDashboard,
  getLocalConfig: () => ({ apiHost: 'https://supabase.capgo.test' }),
  isPlatformAdmin: vi.fn().mockResolvedValue(false),
  normalizeDashboardDateRange: mockNormalizeDashboardDateRange,
  clearSpoof: vi.fn(),
  useConsole: () => ({
    auth: {
      signOut: mockSignOut,
    },
  }),
}))

vi.mock('~/services/websiteAuthCookie', () => ({
  setWebsitePaidUserCookie: vi.fn(),
}))

function createDashboardResponse() {
  return {
    byApp: [],
    global: Array.from({ length: 30 }, (_, index) => ({
      bandwidth: 0,
      build_time_seconds: 0,
      date: `2026-04-${String(index + 1).padStart(2, '0')}`,
      get: 10,
      mau: 5,
      storage: 0,
      storage_byte_hours: 0,
    })),
  }
}

describe('main store initial load lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    mockNormalizeDashboardDateRange.mockReturnValue({
      start: '2026-03-23T00:00:00.000Z',
      end: '2026-04-22T00:00:00.000Z',
    })
    mockGetAllDashboard.mockResolvedValue(createDashboardResponse())
    mockFindBestPlan.mockResolvedValue('team')
    mockSignOut.mockResolvedValue({ error: null })
  })

  it('recovers awaitInitialLoad after an initial failure when updateDashboard is retried', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    mockGetAllDashboard.mockRejectedValueOnce(new Error('network blip'))
    const firstWait = store.awaitInitialLoad()
    await expect(store.updateDashboard('org-1')).rejects.toThrow('network blip')
    await expect(firstWait).rejects.toThrow('network blip')

    const retryPromise = store.updateDashboard('org-1')
    const secondWait = store.awaitInitialLoad()
    await retryPromise
    await expect(secondWait).resolves.toBe(true)
  })

  it('does not leave an unhandled rejection when initial failure has no awaiter', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      mockGetAllDashboard.mockRejectedValueOnce(new Error('initial outage'))
      await expect(store.updateDashboard('org-1')).rejects.toThrow('initial outage')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
    }
    finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('resets awaitInitialLoad on user change and logout', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    store.auth = { id: 'user-a' } as any
    await store.updateDashboard('org-a')
    await expect(store.awaitInitialLoad()).resolves.toBe(true)

    // Switching user creates a fresh pending initial-load promise.
    store.auth = { id: 'user-b' } as any
    let resolvedForUserB = false
    const waitUserB = store.awaitInitialLoad().then(() => {
      resolvedForUserB = true
    })
    await Promise.resolve()
    expect(resolvedForUserB).toBe(false)

    await store.updateDashboard('org-b')
    await waitUserB
    expect(resolvedForUserB).toBe(true)

    // Logout also resets initial load to pending.
    await store.logout()
    let resolvedAfterLogout = false
    const waitAfterLogout = store.awaitInitialLoad().then(() => {
      resolvedAfterLogout = true
    })
    await Promise.resolve()
    expect(resolvedAfterLogout).toBe(false)

    await store.updateDashboard('org-c')
    await waitAfterLogout
    expect(resolvedAfterLogout).toBe(true)
  })

  it('does not reject an already-resolved initial load when a later refresh fails', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()
    await store.updateDashboard('org-1')
    await expect(store.awaitInitialLoad()).resolves.toBe(true)

    mockGetAllDashboard.mockRejectedValueOnce(new Error('later refresh failed'))
    await expect(store.updateDashboard('org-2')).rejects.toThrow('later refresh failed')
    await expect(store.awaitInitialLoad()).resolves.toBe(true)
  })

  it('still resolves pending awaitInitialLoad waiters created before an auth identity change', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const store = useMainStore()

    // Caller awaits initial load before auth is populated.
    const earlyWait = store.awaitInitialLoad()
    store.auth = { id: 'user-late' } as any
    await store.updateDashboard('org-late')

    await expect(earlyWait).resolves.toBe(true)
    await expect(store.awaitInitialLoad()).resolves.toBe(true)
  })

  it('clears in-flight org problem occurrences on auth switch and logout', async () => {
    const { useMainStore } = await import('../src/stores/main.ts')
    const { loadOrgProblemOccurrences } = await import('../src/services/compatibilityEvents.ts')
    const store = useMainStore()

    const event = {
      id: 1,
      app_id: 'com.example.app',
      platform: 'ios',
      source: 'default_channel_version_changed',
      current_version_id: null,
      channel_id: null,
      created_at: '2026-06-03T00:00:00Z',
      change_occurred_at: '2026-06-03T00:00:00Z',
      resolved_at: null,
    }
    let queries = 0
    const releases: Array<() => void> = []
    const client = {
      from(table: string) {
        const query: any = {
          select: () => query,
          in: () => query,
          is: () => query,
          order: () => query,
          lt: () => query,
          limit: () => query,
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            if (table === 'compatibility_events') {
              queries += 1
              return new Promise<void>((release) => {
                releases.push(release)
              })
                .then(() => ({ data: [event], error: null }))
                .then(resolve, reject)
            }
            return Promise.resolve({ data: [], error: null }).then(resolve, reject)
          },
        }
        return query
      },
    } as any

    store.auth = { id: 'user-1' } as any
    const req1 = loadOrgProblemOccurrences(client, ['com.example.app'])
    const req1Dup = loadOrgProblemOccurrences(client, ['com.example.app'])
    expect(req1Dup).toBe(req1)
    await Promise.resolve()
    expect(queries).toBe(1)

    store.auth = { id: 'user-1', email_confirmed_at: '2026-06-03T00:00:00Z' } as any
    expect(loadOrgProblemOccurrences(client, ['com.example.app'])).toBe(req1)
    releases.shift()!()
    await expect(req1).resolves.toMatchObject([{ appId: 'com.example.app', count: 1 }])
    const pending = loadOrgProblemOccurrences(client, ['com.example.app'])

    // Account switch synchronously clears in-flight dedup so a new sign-in never shares user-1's pending request.
    store.auth = { id: 'user-2' } as any
    const req2 = loadOrgProblemOccurrences(client, ['com.example.app'])
    expect(req2).not.toBe(pending)
    await Promise.resolve()
    expect(queries).toBe(3)

    // Logout clears in-flight dedup as well.
    await store.logout()
    const req3 = loadOrgProblemOccurrences(client, ['com.example.app'])
    expect(req3).not.toBe(req2)
    await Promise.resolve()
    expect(queries).toBe(4)

    for (const release of releases)
      release()
    await expect(pending).resolves.toEqual([])
    await expect(req2).resolves.toEqual([])
    await req3
  })
})
