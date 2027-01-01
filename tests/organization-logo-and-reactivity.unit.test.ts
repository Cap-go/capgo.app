// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, effectScope, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { createI18n } from 'vue-i18n'

const USER_ID = '11111111-1111-4111-8111-111111111111'

const mockRpc = vi.fn()
const mockIn = vi.fn()
const mockSelect = vi.fn(() => ({
  in: (...args: unknown[]) => ({
    order: () => ({
      range: () => mockIn(...args),
    }),
  }),
}))
const mockFrom = vi.fn(() => ({ select: mockSelect }))
const mockGetSession = vi.fn()
const mockInvoke = vi.fn()
const mockCreateSignedUrl = vi.fn()

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.com',
  getLocalConfig: () => ({ host: 'https://api.example.com', hostWeb: 'https://web.example.com' }),
  isSpoofed: () => false,
  stripeEnabled: ref(true),
  useConsole: () => ({
    auth: {
      getSession: mockGetSession,
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    functions: { invoke: mockInvoke },
    storage: { from: () => ({ createSignedUrl: mockCreateSignedUrl }) },
    from: mockFrom,
    rpc: mockRpc,
  }),
}))

const mainStore: any = reactive({
  auth: { id: USER_ID },
  user: { id: USER_ID },
  isAdmin: false,
  invalidatePlatformAdminStatus: vi.fn(),
  resolvePlatformAdminStatus: vi.fn(async () => false),
  updateDashboard: vi.fn(async () => undefined),
})

vi.mock('~/stores/main', () => ({ useMainStore: () => mainStore }))
vi.mock('../src/stores/main.ts', () => ({ useMainStore: () => mainStore }))
vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({
    clearCachesForOrg: vi.fn(),
    pathTitle: [],
    groupNameCache: new Map(),
  }),
}))
vi.mock('../src/stores/display.ts', () => ({
  useDisplayStore: () => ({
    clearCachesForOrg: vi.fn(),
    pathTitle: [],
    groupNameCache: new Map(),
  }),
}))
vi.mock('~/stores/dashboardApps', () => ({
  useDashboardAppsStore: () => ({ reset: vi.fn(), fetchApps: vi.fn() }),
}))
vi.mock('../src/stores/dashboardApps.ts', () => ({
  useDashboardAppsStore: () => ({ reset: vi.fn(), fetchApps: vi.fn() }),
}))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({ openDialog: vi.fn(), onDialogDismiss: vi.fn(async () => undefined) }),
}))
vi.mock('~/stores/settingsPermissions', () => ({
  useSettingsPermissionsStore: () => ({ resolvedOrgId: 'org-0', canCreateApp: true }),
}))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))

const routeState = reactive({
  path: '/app/com.example.app0',
  params: { app: 'com.example.app0' } as Record<string, string>,
  query: {} as Record<string, string>,
})

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), currentRoute: { value: routeState } }),
}))

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => ({ t: (k: string) => k }),
  }
})

function makeOrg(index: number, appCount = 0) {
  return {
    'gid': `org-${index}`,
    'created_by': USER_ID,
    'role': 'org_super_admin',
    'is_invite': false,
    'app_count': appCount,
    'logo': `org/org-${index}/logo/logo.png`,
    'name': `Organization ${index}`,
    'password_policy_config': null,
    'enforcing_2fa': false,
    '2fa_has_access': true,
    'password_has_access': true,
    'paying': true,
    'trial_left': 0,
    'can_use_more': true,
  }
}

function issuedToken(token: string, expiresAtSeconds: number) {
  return {
    data: { data: { token, expiresAt: expiresAtSeconds }, error: null },
    error: null,
  }
}

describe('organization logo token refresh and large-account reactivity', () => {
  const baseTime = new Date('2026-06-01T00:00:00Z')
  const baseSeconds = Math.floor(baseTime.getTime() / 1000)

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(baseTime)
    setActivePinia(createPinia())
    mockGetSession.mockResolvedValue({ data: { session: { user: { id: USER_ID } } }, error: null })
    mockIn.mockResolvedValue({ data: [], error: null })
    routeState.path = '/app/com.example.app0'
    routeState.params = { app: 'com.example.app0' }
    routeState.query = {}
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('refreshes 50 org logos with 1 token POST on forceRefresh, 0 POSTs while valid, and preserves working URLs on dropped connections', async () => {
    mockInvoke
      .mockResolvedValueOnce(issuedToken('tok-1', baseSeconds + 7 * 24 * 3600))
      .mockResolvedValueOnce(issuedToken('tok-2', baseSeconds + 7 * 24 * 3600))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(issuedToken('tok-3', baseSeconds + 14 * 24 * 3600))

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())

    mockRpc.mockResolvedValueOnce({
      data: Array.from({ length: 50 }, (_, index) => makeOrg(index)),
      error: null,
    })

    await store.fetchOrganizations()
    await vi.waitFor(() => {
      expect(store.organizations[49]?.logo).toContain('t=tok-1')
    })
    expect(mockInvoke).toHaveBeenCalledTimes(1)

    // Routine refresh (10-min interval / focus / visibility) while 7-day token is still fresh:
    // 0 network requests, 0 Map commits, 0 cache-busted URLs.
    let orgMapCommits = 0
    const stopWatch = watch(() => store.organizations, () => {
      orgMapCommits += 1
    }, { flush: 'sync' })

    const beforeRoutineLogos = store.organizations.map(org => org.logo)
    await store.refreshOrganizationLogos()
    expect(mockInvoke).toHaveBeenCalledTimes(1)
    expect(orgMapCommits).toBe(0)
    expect(store.organizations.map(org => org.logo)).toEqual(beforeRoutineLogos)

    // Explicit forceRefresh (broken logo recovery):
    // exactly 1 token POST for all 50 orgs and 1 batched Map commit.
    await store.refreshOrganizationLogos({ forceRefresh: true })
    expect(mockInvoke).toHaveBeenCalledTimes(2)
    expect(orgMapCommits).toBe(1)
    expect(store.organizations.every(org => org.logo?.includes('t=tok-2'))).toBe(true)
    expect(store.currentOrganization?.logo).toContain('t=tok-2')

    // Dropped connection during forceRefresh:
    // 1 failed attempt, does not throw, returns false, does not wipe working cached logo URLs.
    const workingLogos = store.organizations.map(org => org.logo)
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(false)
    expect(mockInvoke).toHaveBeenCalledTimes(3)
    expect(orgMapCommits).toBe(1)
    expect(store.organizations.map(org => org.logo)).toEqual(workingLogos)

    // Once the 7-day token enters the 1-hour renewal margin, routine refresh mints 1 new token.
    vi.advanceTimersByTime((7 * 24 - 1) * 3600 * 1000 + 1000)
    await store.refreshOrganizationLogos()
    expect(mockInvoke).toHaveBeenCalledTimes(4)
    expect(orgMapCommits).toBe(2)
    expect(store.organizations.every(org => org.logo?.includes('t=tok-3'))).toBe(true)

    stopWatch()
  })

  it('batches 500 organization logo updates into a single Map commit instead of 500 Map clones', async () => {
    mockInvoke.mockResolvedValueOnce(issuedToken('tok-500', baseSeconds + 7 * 24 * 3600))

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())

    mockRpc.mockResolvedValueOnce({
      data: Array.from({ length: 500 }, (_, index) => makeOrg(index)),
      error: null,
    })

    let orgMapCommits = 0
    const stopWatch = watch(() => store.organizations, () => {
      orgMapCommits += 1
    }, { flush: 'sync' })

    await store.fetchOrganizations()
    await vi.waitFor(() => {
      expect(store.organizations[499]?.logo_is_loading).toBe(false)
    })
    stopWatch()

    // 1 commit for initial org list + 1 batched commit for all 500 signed logos.
    expect(orgMapCommits).toBe(2)
    expect(mockInvoke).toHaveBeenCalledTimes(1)
    expect(store.organizations.every(org => org.logo?.includes('t=tok-500') && org.logo_is_loading === false)).toBe(true)
  })

  it('loads 1,000 app icons without triggering O(N) useBreadcrumbs recomputes or rebuilding app options on tab switches', async () => {
    mockInvoke.mockResolvedValueOnce(issuedToken('tok-apps', baseSeconds + 7 * 24 * 3600))

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const { useBreadcrumbs } = await import('../src/composables/useBreadcrumbs.ts')
    const store = useOrganizationStore(pinia)

    const appCount = 1000
    mockRpc.mockResolvedValueOnce({
      data: [makeOrg(0, appCount)],
      error: null,
    })
    mockIn.mockResolvedValueOnce({
      data: Array.from({ length: appCount }, (_, index) => ({
        app_id: `com.example.app${index}`,
        name: `App ${index}`,
        owner_org: 'org-0',
        need_onboarding: false,
        icon_url: `org/org-0/com.example.app${index}/icon.png`,
        onboarding: {},
      })),
      error: null,
    })

    await store.fetchOrganizations({ loadImages: false })
    await store.awaitInitialLoad()

    const scope = effectScope()
    const { segments } = scope.run(() => useBreadcrumbs())!

    const initialCatalogRef = store.getAppsByOrgId('org-0')
    const initialOptionsRef = segments.value[0]?.options
    expect(initialOptionsRef).toHaveLength(appCount)
    expect(segments.value[0]?.iconLoading).toBe(true)

    let segmentRecomputes = 0
    const stopWatch = watch(() => {
      segmentRecomputes += 1
      return segments.value.map(segment => `${segment.id}:${segment.label}`).join('|')
    }, () => {}, { flush: 'sync' })
    segmentRecomputes = 0

    // Trigger batched icon signing for all 1,000 apps.
    await store.dedupFetchOrganizations({ loadImages: true })
    await vi.waitFor(() => {
      expect(store.getAppByAppId('com.example.app999')?.icon_url_loading).toBe(false)
    })
    await nextTick()

    // Loading 1,000 icons must not trigger any O(N) segments recomputes or replace the catalog array.
    expect(segmentRecomputes).toBe(0)
    expect(store.getAppsByOrgId('org-0')).toBe(initialCatalogRef)
    expect(segments.value[0]?.options).toBe(initialOptionsRef)
    expect(mockInvoke).toHaveBeenCalledTimes(1)

    // Lazy getters still return the freshly signed icon URLs for both trigger and dropdown options.
    expect(segments.value[0]?.iconLoading).toBe(false)
    expect(segments.value[0]?.iconUrl).toContain('com.example.app0%2Ficon.png')
    expect(segments.value[0]?.iconUrl).toContain('t=tok-apps')
    expect(segments.value[0]?.options?.[999]?.iconLoading).toBe(false)
    expect(segments.value[0]?.options?.[999]?.iconUrl).toContain('com.example.app999%2Ficon.png')

    // Navigating across in-app sections reuses the memoized appOptions array while updating active/to lazily.
    routeState.path = '/app/com.example.app0/bundles'
    expect(segments.value[0]?.options).toBe(initialOptionsRef)
    expect(segments.value[0]?.options?.[1]?.to).toBe('/app/com.example.app1/bundles')

    routeState.path = '/app/com.example.app1/channels'
    routeState.params = { app: 'com.example.app1' }
    expect(segments.value[0]?.options).toBe(initialOptionsRef)
    expect(segments.value[0]?.options?.[0]?.active).toBe(false)
    expect(segments.value[0]?.options?.[1]?.active).toBe(true)
    expect(segments.value[0]?.options?.[0]?.to).toBe('/app/com.example.app0/channels')

    stopWatch()
    scope.stop()
  })

  it('uses non-forced refresh on routine interval/focus checks and forceRefresh on broken logo @error in DropdownOrganization', async () => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('nextTick', nextTick)
    vi.stubGlobal('useTemplateRef', useTemplateRef)
    vi.stubGlobal('useRoute', () => routeState)
    vi.stubGlobal('useRouter', () => ({ push: vi.fn(), replace: vi.fn(), currentRoute: { value: routeState } }))
    vi.stubGlobal('onClickOutside', vi.fn())
    vi.stubGlobal('onKeyStroke', vi.fn())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))

    mockInvoke
      .mockResolvedValueOnce(issuedToken('tok-mount', baseSeconds + 7 * 24 * 3600))
      .mockResolvedValueOnce(issuedToken('tok-broken-recovery', baseSeconds + 7 * 24 * 3600))

    mockRpc.mockResolvedValueOnce({
      data: Array.from({ length: 5 }, (_, index) => makeOrg(index)),
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const { default: DropdownOrganization } = await import('../src/components/dashboard/DropdownOrganization.vue')
    const store = useOrganizationStore(pinia)
    const refreshSpy = vi.spyOn(store, 'refreshOrganizationLogos')

    const container = document.createElement('div')
    document.body.appendChild(container)
    let mountedApp: App | undefined
    try {
      mountedApp = createApp(DropdownOrganization)
      mountedApp.use(pinia)
      mountedApp.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
      mountedApp.mount(container)

      await vi.waitFor(() => {
        expect(store.currentOrganization?.logo).toContain('t=tok-mount')
      })
      expect(mockInvoke).toHaveBeenCalledTimes(1)

      // Advance 10 minutes to fire the routine interval check -> forceRefresh: false -> 0 new token POSTs.
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      expect(refreshSpy).toHaveBeenCalledWith({ forceRefresh: false })
      expect(mockInvoke).toHaveBeenCalledTimes(1)

      // Broken logo @error -> forceRefresh: true -> 1 token POST recovers all org logos.
      const triggerLogo = container.querySelector<HTMLImageElement>('[data-test="org-switcher"] img')
      expect(triggerLogo).not.toBeNull()
      triggerLogo!.dispatchEvent(new Event('error'))

      await vi.waitFor(() => {
        expect(store.currentOrganization?.logo).toContain('t=tok-broken-recovery')
      })
      expect(refreshSpy).toHaveBeenLastCalledWith({ forceRefresh: true })
      expect(mockInvoke).toHaveBeenCalledTimes(2)
      expect(store.organizations.every(org => org.logo?.includes('t=tok-broken-recovery'))).toBe(true)
    }
    finally {
      mountedApp?.unmount()
      container.remove()
    }
  })

  it('recovers broken logos after a failed offline forced refresh once the connection returns', async () => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('nextTick', nextTick)
    vi.stubGlobal('useTemplateRef', useTemplateRef)
    vi.stubGlobal('useRoute', () => routeState)
    vi.stubGlobal('useRouter', () => ({ push: vi.fn(), replace: vi.fn(), currentRoute: { value: routeState } }))
    vi.stubGlobal('onClickOutside', vi.fn())
    vi.stubGlobal('onKeyStroke', vi.fn())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))

    mockInvoke
      .mockResolvedValueOnce(issuedToken('tok-initial', baseSeconds + 7 * 24 * 3600))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(issuedToken('tok-online-again', baseSeconds + 7 * 24 * 3600))

    mockRpc.mockResolvedValueOnce({
      data: [makeOrg(0)],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const { default: DropdownOrganization } = await import('../src/components/dashboard/DropdownOrganization.vue')
    const store = useOrganizationStore(pinia)

    const container = document.createElement('div')
    document.body.appendChild(container)
    let mountedApp: App | undefined
    try {
      mountedApp = createApp(DropdownOrganization)
      mountedApp.use(pinia)
      mountedApp.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
      mountedApp.mount(container)

      await vi.waitFor(() => {
        expect(store.currentOrganization?.logo).toContain('t=tok-initial')
      })

      // First @error while offline fails to refresh token, so logo stays on old URL.
      const triggerLogo = container.querySelector<HTMLImageElement>('[data-test="org-switcher"] img')!
      triggerLogo.dispatchEvent(new Event('error'))
      await vi.waitFor(() => {
        expect(mockInvoke).toHaveBeenCalledTimes(2)
      })
      expect(store.currentOrganization?.logo).toContain('t=tok-initial')

      // Rapid focus inside the 10s backoff window does not spam retries.
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
      expect(mockInvoke).toHaveBeenCalledTimes(2)

      // Once backoff elapses and connection returns, the next focus forces a refresh and recovers the logo.
      await vi.advanceTimersByTimeAsync(10_000)
      window.dispatchEvent(new Event('focus'))
      await vi.waitFor(() => {
        expect(store.currentOrganization?.logo).toContain('t=tok-online-again')
      })
      expect(mockInvoke).toHaveBeenCalledTimes(3)

      // First @error while online recovers immediately and records the logo key.
      mockInvoke.mockResolvedValueOnce(issuedToken('tok-first-online-recovery', baseSeconds + 7 * 24 * 3600))
      triggerLogo.dispatchEvent(new Event('error'))
      await vi.waitFor(() => {
        expect(store.currentOrganization?.logo).toContain('t=tok-first-online-recovery')
      })
      expect(mockInvoke).toHaveBeenCalledTimes(4)

      // A second @error on the same logo schedules a forced refresh on the next 10-min interval
      // without issuing an immediate token request or retrying on focus before the interval elapses.
      mockInvoke.mockResolvedValueOnce(issuedToken('tok-second-recovery', baseSeconds + 7 * 24 * 3600))
      triggerLogo.dispatchEvent(new Event('error'))
      await vi.advanceTimersByTimeAsync(0)
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
      expect(mockInvoke).toHaveBeenCalledTimes(4)
      expect(store.currentOrganization?.logo).toContain('t=tok-first-online-recovery')

      // After the 10-minute refresh interval elapses, routine check (focus or interval) runs the scheduled forced refresh.
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      window.dispatchEvent(new Event('focus'))
      await vi.waitFor(() => {
        expect(store.currentOrganization?.logo).toContain('t=tok-second-recovery')
      })
      expect(mockInvoke).toHaveBeenCalledTimes(5)
    }
    finally {
      mountedApp?.unmount()
      container.remove()
    }
  })

  it('applies backoff after a failed routine legacy-logo refresh instead of retrying on every focus', async () => {
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('nextTick', nextTick)
    vi.stubGlobal('useTemplateRef', useTemplateRef)
    vi.stubGlobal('useRoute', () => routeState)
    vi.stubGlobal('useRouter', () => ({ push: vi.fn(), replace: vi.fn(), currentRoute: { value: routeState } }))
    vi.stubGlobal('onClickOutside', vi.fn())
    vi.stubGlobal('onKeyStroke', vi.fn())
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))

    const legacyLogo0 = 'https://legacy.supabase.co/storage/v1/object/sign/images/org/0/logo/old0.png?token=old0'
    const legacyLogo1 = 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/old1.png?token=old1'
    mockRpc.mockResolvedValueOnce({
      data: [
        { ...makeOrg(0), logo: legacyLogo0 },
        { ...makeOrg(1), logo: legacyLogo1 },
      ],
      error: null,
    })

    // Initial mount signs both legacy logos.
    mockCreateSignedUrl
      .mockResolvedValueOnce({ data: { signedUrl: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/0/logo/old0.png?token=initial0' }, error: null })
      .mockResolvedValueOnce({ data: { signedUrl: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/old1.png?token=initial1' }, error: null })
      // Routine refresh 10 minutes later fails transiently (HTTP 502) for both legacy logos.
      .mockResolvedValueOnce({ data: null, error: { context: { status: 502 }, message: 'Bad Gateway' } })
      .mockResolvedValueOnce({ data: null, error: { context: { status: 502 }, message: 'Bad Gateway' } })
      // Next attempt after backoff recovers.
      .mockResolvedValueOnce({ data: { signedUrl: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/0/logo/old0.png?token=recovered0' }, error: null })
      .mockResolvedValueOnce({ data: { signedUrl: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/old1.png?token=recovered1' }, error: null })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const { default: DropdownOrganization } = await import('../src/components/dashboard/DropdownOrganization.vue')
    const store = useOrganizationStore(pinia)

    const container = document.createElement('div')
    document.body.appendChild(container)
    let mountedApp: App | undefined
    try {
      mountedApp = createApp(DropdownOrganization)
      mountedApp.use(pinia)
      mountedApp.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
      mountedApp.mount(container)

      await vi.waitFor(() => {
        expect(store.organizations[0]?.logo).toContain('token=initial0')
      })
      expect(mockCreateSignedUrl).toHaveBeenCalledTimes(2)

      // Advance 20 minutes so the 15-min legacy signedUrlCache expires and the routine interval hits HTTP 502 (2 calls: total 4).
      await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
      await vi.waitFor(() => {
        expect(mockCreateSignedUrl).toHaveBeenCalledTimes(4)
      })

      // 5 rapid focus events inside the 10s backoff window do NOT spam sign calls.
      for (let i = 0; i < 5; i += 1) {
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(0)
      }
      expect(mockCreateSignedUrl).toHaveBeenCalledTimes(4)
      expect(mockInvoke).not.toHaveBeenCalled()

      // Once the 10s backoff elapses, focus retries once and recovers.
      await vi.advanceTimersByTimeAsync(10_000)
      window.dispatchEvent(new Event('focus'))
      await vi.waitFor(() => {
        expect(store.organizations[0]?.logo).toContain('token=recovered0')
      })
      expect(mockCreateSignedUrl).toHaveBeenCalledTimes(6)
      expect(mockInvoke).not.toHaveBeenCalled()
    }
    finally {
      mountedApp?.unmount()
      container.remove()
    }
  })

  it('preserves deep reactivity on getOrgByAppId() for in-place stats_updated_at writes', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ ...makeOrg(0, 1), logo: null, stats_updated_at: '2026-01-01T00:00:00Z' }],
      error: null,
    })
    mockIn.mockResolvedValueOnce({
      data: [{ app_id: 'com.example.app0', name: 'App 0', owner_org: makeOrg(0, 1).gid, need_onboarding: false, icon_url: null }],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(pinia)
    await store.fetchOrganizations()
    await store.awaitInitialLoad()

    const org = store.getOrgByAppId('com.example.app0')
    expect(org).toBeDefined()

    const seenUpdates: Array<string | null | undefined> = []
    const stop = watch(() => store.getOrgByAppId('com.example.app0')?.stats_updated_at, value => seenUpdates.push(value), { flush: 'sync' })
    org!.stats_updated_at = '2026-01-02T00:00:00Z'
    expect(seenUpdates).toEqual(['2026-01-02T00:00:00Z'])
    stop()
  })

  it('commits relative-path organization logos immediately without waiting for a slow legacy storage URL', async () => {
    mockInvoke.mockResolvedValueOnce(issuedToken('tok-fast-relative', baseSeconds + 7 * 24 * 3600))
    let resolveLegacy!: (value: { data: { signedUrl: string }, error: null }) => void
    mockCreateSignedUrl.mockImplementationOnce(() => new Promise((resolve) => {
      resolveLegacy = resolve
    }))

    mockRpc.mockResolvedValueOnce({
      data: [
        makeOrg(0),
        {
          ...makeOrg(1),
          logo: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/old.png?token=old',
        },
      ],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(pinia)

    const fetchPromise = store.fetchOrganizations()

    // Relative-path org logo commits while the legacy storage URL request is still pending.
    await vi.waitFor(() => {
      const fastOrg = store.organizations.find(o => o.gid === makeOrg(0).gid)
      expect(fastOrg?.logo).toContain('t=tok-fast-relative')
      expect(fastOrg?.logo_is_loading).toBe(false)
    })
    const slowOrgPending = store.organizations.find(o => o.gid === makeOrg(1).gid)
    expect(slowOrgPending?.logo_is_loading).toBe(true)

    resolveLegacy({ data: { signedUrl: 'https://signed.example.com/legacy-org-1.png' }, error: null })
    await fetchPromise

    await vi.waitFor(() => {
      const slowOrgDone = store.organizations.find(o => o.gid === makeOrg(1).gid)
      expect(slowOrgDone?.logo).toBe('https://signed.example.com/legacy-org-1.png')
      expect(slowOrgDone?.logo_is_loading).toBe(false)
    })
  })

  it('does not overwrite a newer refreshed logo when a slower legacy URL finishes after onPartial', async () => {
    mockInvoke
      .mockResolvedValueOnce(issuedToken('tok-A', baseSeconds + 7 * 24 * 3600))
      .mockResolvedValueOnce(issuedToken('tok-B', baseSeconds + 7 * 24 * 3600))

    let resolveLegacy!: (value: { data: { signedUrl: string }, error: null }) => void
    mockCreateSignedUrl
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveLegacy = resolve
      }))
      .mockResolvedValueOnce({ data: { signedUrl: 'https://signed.example.com/legacy-refreshed.png' }, error: null })

    mockRpc.mockResolvedValueOnce({
      data: [
        makeOrg(0),
        {
          ...makeOrg(1),
          logo: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/old.png?token=old',
        },
      ],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(pinia)

    const fetchPromise = store.fetchOrganizations()

    await vi.waitFor(() => {
      expect(store.organizations.find(o => o.gid === makeOrg(0).gid)?.logo).toContain('t=tok-A')
    })

    // A forced refresh updates org-0 to tok-B while org-1's legacy request is still in flight.
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(true)
    expect(store.organizations.find(o => o.gid === makeOrg(0).gid)?.logo).toContain('t=tok-B')

    // When the slow initial legacy request finishes, org-0 must stay on tok-B (never revert to tok-A).
    resolveLegacy({ data: { signedUrl: 'https://signed.example.com/legacy-initial.png' }, error: null })
    await fetchPromise
    expect(store.organizations.find(o => o.gid === makeOrg(0).gid)?.logo).toContain('t=tok-B')
  })

  it('returns true from refreshOrganizationLogos when shared token succeeds even if a legacy logo 404s', async () => {
    mockInvoke
      .mockResolvedValueOnce(issuedToken('tok-1', baseSeconds + 7 * 24 * 3600))
      .mockResolvedValueOnce(issuedToken('tok-2', baseSeconds + 7 * 24 * 3600))
    mockCreateSignedUrl.mockResolvedValue({ data: null, error: { message: 'Object not found' } })

    mockRpc.mockResolvedValueOnce({
      data: [
        makeOrg(0),
        {
          ...makeOrg(1),
          logo: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/deleted.png?token=old',
        },
      ],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(pinia)

    // Empty store returns true explicitly.
    await expect(store.refreshOrganizationLogos()).resolves.toBe(true)

    await store.fetchOrganizations()
    await vi.waitFor(() => {
      expect(store.organizations.find(o => o.gid === makeOrg(0).gid)?.logo).toContain('t=tok-1')
    })

    // Shared token refresh succeeds -> returns true despite missing legacy logo 404.
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(true)
    expect(store.organizations.find(o => o.gid === makeOrg(0).gid)?.logo).toContain('t=tok-2')
  })

  it('distinguishes permanent 404 from transient failure on legacy-only organization lists', async () => {
    mockCreateSignedUrl
      .mockResolvedValueOnce({ data: null, error: { status: 404, message: 'Object not found' } })
      .mockResolvedValueOnce({ data: null, error: { status: 404, message: 'Object not found' } })
      .mockRejectedValueOnce(new Error('network down'))

    mockRpc.mockResolvedValueOnce({
      data: [
        {
          ...makeOrg(0),
          logo: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/0/logo/deleted.png?token=old',
        },
      ],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(pinia)
    await store.fetchOrganizations()

    // Permanent 404 on legacy-only list -> returns true so throttle/force flags do not stay stuck open.
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(true)
    // Transient network drop on legacy-only list -> returns false so recovery retries when back online.
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(false)
  })

  it('treats error.context.status 400/403 as permanent and does not fail shared token refresh on a legacy 502', async () => {
    mockInvoke
      .mockResolvedValueOnce(issuedToken('tok-ctx-1', baseSeconds + 7 * 24 * 3600))
      .mockResolvedValueOnce(issuedToken('tok-ctx-2', baseSeconds + 7 * 24 * 3600))
    mockCreateSignedUrl
      .mockResolvedValueOnce({ data: null, error: { context: { status: 403 }, message: 'Forbidden origin' } })
      .mockResolvedValueOnce({ data: null, error: { context: { status: 502 }, message: 'Bad Gateway' } })

    mockRpc.mockResolvedValueOnce({
      data: [
        makeOrg(0),
        {
          ...makeOrg(1),
          logo: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/1/logo/disallowed.png?token=old',
        },
      ],
      error: null,
    })

    const pinia = createPinia()
    setActivePinia(pinia)
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(pinia)
    await store.fetchOrganizations()

    // Shared token succeeds -> returns true even when a legacy logo returns 502.
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(true)
    expect(store.organizations.find(o => o.gid === makeOrg(0).gid)?.logo).toContain('t=tok-ctx-2')

    // Legacy-only list with error.context.status === 400 returns true (permanent).
    mockCreateSignedUrl
      .mockResolvedValueOnce({ data: null, error: { context: { status: 400 }, message: 'Invalid path' } })
      .mockResolvedValueOnce({ data: null, error: { context: { status: 400 }, message: 'Invalid path' } })
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          ...makeOrg(2),
          logo: 'https://legacy.supabase.co/storage/v1/object/sign/images/org/2/logo/bad.png?token=old',
        },
      ],
      error: null,
    })
    await store.fetchOrganizations()
    await expect(store.refreshOrganizationLogos({ forceRefresh: true })).resolves.toBe(true)
  })
})
