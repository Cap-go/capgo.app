// @vitest-environment happy-dom

import { describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref } from 'vue'
import AppOnboardingFlow from '../src/components/dashboard/AppOnboardingFlow.vue'
import { invokeCapgoApi } from '../src/services/capgoApi'
import { sendOnboardingEvent } from '../src/services/onboardingTracking'
import { clearOnboardingAppDraft } from '../src/utils/onboardingAppDraft'

const writerMocks = vi.hoisted(() => ({
  abTestAssignments: {} as Record<string, unknown>,
  dialog: {
    lastButtonRole: null as string | null,
    onDialogDismiss: vi.fn(async () => undefined),
    openDialog: vi.fn(),
  },
  loadApp: vi.fn(),
  main: {
    auth: { id: 'user-bento-retry' },
    authGeneration: 1,
    awaitInitialLoad: vi.fn(async () => undefined),
    isAdmin: false,
    plans: [],
    user: {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {},
    },
  },
  organization: {
    getOrgByAppId: vi.fn(),
    setCurrentOrganization: vi.fn(),
    awaitInitialLoad: vi.fn(async () => undefined),
    currentOrganization: null as { gid: string, name: string, onboarding?: unknown } | null,
    organizations: [],
    updateAppOnboarding: vi.fn(),
    upsertOrganizationApp: vi.fn(),
  },
  refreshUser: vi.fn(),
  replaceUserOnboardingIfUnchanged: vi.fn(),
  route: { query: {} as Record<string, string> },
  router: {
    push: vi.fn(),
    replace: vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined),
  },
  sendOnboardingEvent: vi.fn(),
  storageUpload: vi.fn(async (..._args: unknown[]) => ({ error: null })),
}))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string, params?: { appId?: string }) => key === 'app-onboarding-use-id' ? `Use ${params?.appId}` : key }) }))
vi.mock('vue-router', () => ({
  useRoute: () => writerMocks.route,
  useRouter: () => writerMocks.router,
}))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../src/components/dashboard/ChannelCreateOnboarding.vue', () => ({
  default: {
    emits: ['continue'],
    template: '<button type="button" data-test="resumed-channel-create" @click="$emit(\'continue\')" />',
  },
}))
vi.mock('~/services/apikeys', () => ({
  createDefaultApiKey: vi.fn(),
  findUsablePlainApiKey: vi.fn(async () => 'test-api-key'),
  shareInFlightApiKeyLoad: vi.fn(async (_key: unknown, load: () => Promise<unknown>) => load()),
}))
vi.mock('~/services/onboardingTracking', () => ({
  APP_ONBOARDING_READY_EVENT: 'app:onboarding_ready',
  sendOnboardingEvent: writerMocks.sendOnboardingEvent,
}))
vi.mock('~/services/capgoApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/capgoApi')>()
  return {
    ...actual,
    invokeCapgoApi: vi.fn(async () => ({ data: { assignments: writerMocks.abTestAssignments }, error: null })),
  }
})
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  PROD_API_URL: 'https://api.capgo.app',
  isLocal: () => false,
  useConsole: () => {
    return {
      from: (table: string) => {
        const query = {
          update: (payload: Record<string, unknown>) => ({
            eq: (columnOrUserId: string, _expectedValue?: unknown) => table === 'apps'
              ? Promise.resolve({ data: null, error: null })
              : ({
                  filter: (_column: string, _operator: string, expected: string) => ({
                    select: () => ({ maybeSingle: () => writerMocks.replaceUserOnboardingIfUnchanged(columnOrUserId, JSON.parse(expected), payload.onboarding) }),
                  }),
                }),
          }),
          eq: () => query,
          limit: () => Promise.resolve({ data: [], error: null }),
          maybeSingle: writerMocks.refreshUser,
          select: () => query,
          single: table === 'apps' ? writerMocks.loadApp : vi.fn(),
        }
        return query
      },
      rpc: vi.fn(async () => ({ data: null, error: null })),
      storage: {
        from: () => ({
          upload: (...args: unknown[]) => writerMocks.storageUpload(...args),
        }),
      },
    }
  },
}))
vi.mock('~/services/userOnboardingWriteQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/userOnboardingWriteQueue')>()
  return {
    ...actual,
    replaceUserOnboardingIfUnchanged: writerMocks.replaceUserOnboardingIfUnchanged,
  }
})
vi.mock('~/stores/dashboardApps', () => ({ useDashboardAppsStore: () => ({ upsertApp: vi.fn() }) }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => writerMocks.dialog,
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => writerMocks.main }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => writerMocks.organization }))

describe('app onboarding progress analytics integration', () => {
  it('records a final setup view only after the saved setup screen renders', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.route.query = {}
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        profile_completed_at: '2026-10-20T10:00:00.000Z',
        app_id: 'com.example.final',
        final_step: 'setup',
        flow: 'pre_org',
        setup_stage: 'cli',
        status: 'in_progress',
        step: 'setup',
        updated_at: '2026-09-21T00:00:00.000Z',
      },
    }
    writerMocks.loadApp.mockResolvedValue({
      data: {
        android_store_url: null,
        app_id: 'com.example.final',
        existing_app: true,
        icon_url: null,
        ios_store_url: null,
        name: 'Test App',
        onboarding: { setup: { todo_list_version: 3, steps: {} } },
        owner_org: 'test-org',
      },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false })) })
    vi.mocked(sendOnboardingEvent).mockClear()
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true, setupAppId: 'com.example.final' })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(vi.mocked(sendOnboardingEvent).mock.calls.some(call => call[0] === 'onboarding_step_viewed' && call[1]?.step === 'setup')).toBe(true))
      expect(container.querySelector('[data-test="onboarding-setup-cli"]')).not.toBeNull()
      expect(vi.mocked(sendOnboardingEvent).mock.calls.some(call => call[0] === 'onboarding_step_viewed' && call[1]?.step === 'channel')).toBe(false)
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it.each([true, false])('leaves Getting started for the app page when its app cannot load (preOrg=%s)', async (preOrg) => {
    const previousUser = writerMocks.main.user
    const previousOrganization = writerMocks.organization.currentOrganization
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    // Saved setup for another app must not hijack Getting started for this one.
    writerMocks.main.user = {
      id: 'user-missing-app',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        profile_completed_at: '2026-10-20T10:00:00.000Z',
        app_id: 'com.example.other',
        final_step: 'setup',
        flow: 'pre_org',
        setup_stage: 'cli',
        status: 'in_progress',
        step: 'setup',
        updated_at: '2026-09-21T00:00:00.000Z',
      },
    }
    writerMocks.loadApp.mockResolvedValue({ data: null, error: { message: 'not found' } })
    writerMocks.router.replace.mockClear()
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false })) })
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg, setupAppId: 'com.example.missing' })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/com.example.missing'))
      expect(writerMocks.router.replace).not.toHaveBeenCalledWith('/app/com.example.other/getting-started')
      expect(container.querySelector('[data-test="app-onboarding-name"]')).toBeNull()
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      writerMocks.organization.currentOrganization = previousOrganization
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('continues the creation attempt when Getting started receives the setup handoff', async () => {
    const previousUser = writerMocks.main.user
    const previousOrganization = writerMocks.organization.currentOrganization
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const previousHistoryState: unknown = window.history.state
    const appId = 'com.example.handoff'
    const attemptId = '0c8f5d4e-7a1b-4c3d-9e2f-1a2b3c4d5e6f'
    const runId = 'ir_5f1e2d3c-4b5a-4968-8776-655443322110'
    const abtests = { new_channel: { assigned_at: '2026-09-21T00:00:00.000Z', branch: 'A' } }
    writerMocks.abTestAssignments = abtests
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        profile_completed_at: '2026-10-20T10:00:00.000Z',
        abtests,
        app_id: appId,
        flow: 'existing_org',
        last_run_id: runId,
        onboarding_attempt_id: attemptId,
        setup_stage: 'channel-routing',
        status: 'in_progress',
        step: 'channel',
        updated_at: '2026-09-21T00:00:00.000Z',
      },
    }
    writerMocks.loadApp.mockReset()
    writerMocks.loadApp.mockResolvedValue({
      data: {
        android_store_url: null,
        app_id: appId,
        existing_app: true,
        icon_url: null,
        ios_store_url: null,
        name: 'Handoff App',
        onboarding: { setup: { todo_list_version: 3, steps: {} } },
        owner_org: 'test-org',
      },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false })) })
    window.history.replaceState({
      capgoOnboardingSetupHandoff: { appId, attemptId, flow: 'existing_org', previousStep: 'app_icon', runId },
      unrelated: 'kept',
    }, '')
    vi.mocked(sendOnboardingEvent).mockClear()
    writerMocks.dialog.openDialog.mockClear()
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false, setupAppId: appId })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-setup-cli"]')).not.toBeNull())
      await vi.waitFor(() => expect(vi.mocked(sendOnboardingEvent).mock.calls.some(call => call[0] === 'onboarding_step_viewed' && call[1]?.step === 'setup')).toBe(true))

      const setupView = vi.mocked(sendOnboardingEvent).mock.calls.find(call => call[0] === 'onboarding_step_viewed' && call[1]?.step === 'setup')
      expect(setupView?.[1]).toMatchObject({
        flow: 'existing_org',
        onboarding_attempt_id: attemptId,
        onboarding_run_id: runId,
        previous_step: 'app_icon',
        resumed: false,
      })
      expect(vi.mocked(sendOnboardingEvent).mock.calls.some(call => call[0] === 'onboarding_resume_dialog_skipped')).toBe(false)
      expect(writerMocks.dialog.openDialog).not.toHaveBeenCalled()
      // A reload of Getting started is a new visit, not the creation handoff.
      expect(window.history.state).toEqual({ unrelated: 'kept' })
    }
    finally {
      app.unmount()
      await new Promise(resolve => setTimeout(resolve, 0))
      window.history.replaceState(previousHistoryState, '')
      writerMocks.main.user = previousUser
      writerMocks.main.authGeneration += 1
      writerMocks.organization.currentOrganization = previousOrganization
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('preserves server-owned state from the refreshed CAS snapshot on retry', async () => {
    const previousUser = writerMocks.main.user
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const initialBentoEvents = {
      'cli:command_invoked': {
        details: [{ observed_at: '2026-08-22T10:00:00.000Z' }],
        occurrence_count: 1,
        sent_at: '2026-08-22T10:00:01.000Z',
      },
    }
    const refreshedBentoEvents = {
      'cli:command_invoked': {
        details: [
          { observed_at: '2026-08-22T10:00:00.000Z' },
          { observed_at: '2026-08-22T10:05:00.000Z' },
        ],
        occurrence_count: 2,
        sent_at: '2026-08-22T10:05:01.000Z',
      },
    }
    const initialABTests = {
      new_emails: {
        assigned_at: '2026-08-23T13:15:06.300Z',
        branch: 'A',
      },
    }
    const refreshedABTests = {
      new_emails: {
        assigned_at: '2026-08-23T13:15:06.300Z',
        branch: 'B',
      },
    }
    const initialOnboarding = {
      profile_completed_at: '2026-10-20T10:00:00.000Z',
      abtests: initialABTests,
      bento_events: initialBentoEvents,
      future_server_state: { revision: 1 },
    }
    const refreshedOnboarding = {
      abtests: refreshedABTests,
      bento_events: refreshedBentoEvents,
      future_server_state: { revision: 2 },
    }
    writerMocks.refreshUser.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.main.user = {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: initialOnboarding,
    }
    writerMocks.refreshUser.mockResolvedValueOnce({
      data: { ...writerMocks.main.user, onboarding: refreshedOnboarding },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged
      .mockResolvedValueOnce({ data: null, error: null })
      .mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged).toHaveBeenCalledTimes(2))

      expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[0]?.[2]).toEqual(expect.objectContaining({
        abtests: initialABTests,
        bento_events: initialBentoEvents,
        future_server_state: { revision: 1 },
      }))
      expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[1]?.[1]).toEqual(refreshedOnboarding)
      expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[1]?.[2]).toEqual(expect.objectContaining({
        abtests: refreshedABTests,
        bento_events: refreshedBentoEvents,
        future_server_state: { revision: 2 },
      }))
      expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[1]?.[2]?.abtests).not.toEqual(initialABTests)
      expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[1]?.[2]?.bento_events).not.toEqual(initialBentoEvents)
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('preserves the saved user intent and channel assignment when resuming the first app', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const assignedAt = '2026-09-11T10:00:00.000Z'
    const currentOnboarding = {
      profile_completed_at: '2026-10-20T10:00:00.000Z',
      abtests: {
        new_channel: {
          assigned_at: assignedAt,
          branch: 'A',
        },
      },
      flow: 'pre_org',
      intent: 'ota',
      status: 'in_progress',
      step: 'organization',
      updated_at: '2026-09-11T10:01:00.000Z',
    }
    writerMocks.route.query = {}
    writerMocks.organization.currentOrganization = {
      gid: 'resumed-org',
      name: 'Resumed Org',
      onboarding: { intent: 'builder' },
    }
    writerMocks.abTestAssignments = currentOnboarding.abtests
    writerMocks.main.user = {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: currentOnboarding,
    }
    writerMocks.loadApp.mockReset()
    writerMocks.loadApp.mockResolvedValue({
      data: {
        android_store_url: null,
        app_id: 'com.example.resumed',
        existing_app: true,
        icon_url: null,
        ios_store_url: null,
        name: 'Resumed App',
        owner_org: 'resumed-org',
      },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    })
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true, setupAppId: 'com.example.resumed' })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged).toHaveBeenCalled())

      const persistedOnboarding = writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[0]?.[2]
      expect(persistedOnboarding).toEqual(expect.objectContaining({
        abtests: currentOnboarding.abtests,
        intent: 'ota',
      }))
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('clears the persisted intent when the user explicitly restarts onboarding', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const currentOnboarding = {
      profile_completed_at: '2026-10-20T10:00:00.000Z',
      abtests: {
        new_channel: {
          assigned_at: '2026-09-11T10:00:00.000Z',
          branch: 'A',
        },
      },
      flow: 'pre_org',
      intent: 'ota',
      status: 'in_progress',
      step: 'organization',
      updated_at: '2026-09-11T10:01:00.000Z',
    }
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-restart'
    writerMocks.abTestAssignments = currentOnboarding.abtests
    writerMocks.main.user = {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: currentOnboarding,
    }
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    })
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged).toHaveBeenCalled())

      expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls[0]?.[2]).not.toHaveProperty('intent')
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('keeps the saved company when restart persistence fails and the app name changes', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const currentOnboarding = {
      profile_completed_at: '2026-10-20T10:00:00.000Z',
      abtests: {
        new_channel: {
          assigned_at: '2026-09-11T10:00:00.000Z',
          branch: 'A',
        },
      },
      flow: 'pre_org',
      intent: 'ota',
      org_name: 'Saved Company',
      status: 'in_progress',
      step: 'organization',
      updated_at: '2026-09-11T10:01:00.000Z',
    }
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-restart'
    writerMocks.abTestAssignments = currentOnboarding.abtests
    writerMocks.main.user = { ...previousUser, onboarding: currentOnboarding }
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged
      .mockResolvedValueOnce({ data: null, error: new Error('restart write failed') })
      .mockResolvedValueOnce({ data: null, error: new Error('restart retry failed') })
      .mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    })
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls.length).toBeGreaterThanOrEqual(3))
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-intent-ota"]')).not.toBeNull())
      expect(writerMocks.main.user.onboarding).toMatchObject({ org_name: 'Saved Company' })

      container.querySelector<HTMLButtonElement>('[data-test="onboarding-intent-ota"]')!.click()
      await nextTick()
      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-continue-intent"]')!.click()
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())

      const appName = container.querySelector<HTMLInputElement>('[data-test="app-onboarding-name"]')!
      const next = container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-continue"]')!
      appName.value = '   '
      appName.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      next.click()
      await nextTick()
      expect(appName.getAttribute('aria-describedby')).toBe('app-name-error')
      expect(container.querySelector('#app-name-error')?.getAttribute('role')).toBe('alert')

      appName.value = 'Different App'
      appName.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      expect(container.querySelector('#app-name-error')).toBeNull()
      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-continue"]')!.click()
      await nextTick()
      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-continue"]')!.click()
      await nextTick()

      expect(container.querySelector('[data-test="onboarding-company-name-summary"]')?.textContent).toBe('Saved Company')
      expect(container.querySelector('[data-test="onboarding-org-name"]')).toBeNull()
      await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toMatchObject({
        app_name: 'Different App',
        generated_app_id: 'com.saved.company.different.app',
        org_name: 'Saved Company',
      }))
      expect(writerMocks.main.user.onboarding).not.toHaveProperty('app_id')
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('emits the pending app ready event only after the final setup screen renders', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const pendingApp = {
      android_store_url: null,
      app_id: 'com.example.pending-ready',
      existing_app: true,
      icon_url: null,
      ios_store_url: null,
      name: 'Pending ready app',
      need_onboarding: true,
      onboarding: {},
      owner_org: 'ready-org',
    }
    const abtests = { new_channel: { assigned_at: '2026-09-21T00:00:00.000Z', branch: 'A' } }
    writerMocks.route.query = {}
    writerMocks.organization.currentOrganization = {
      gid: pendingApp.owner_org,
      name: 'Ready Org',
      onboarding: { intent: 'ota' },
    }
    writerMocks.main.user = {
      id: 'user-bento-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        profile_completed_at: '2026-10-20T10:00:00.000Z',
        abtests,
        app_id: pendingApp.app_id,
        flow: 'existing_org',
        setup_stage: 'channel-create',
        status: 'in_progress',
        step: 'channel',
        updated_at: '2026-09-21T00:00:00.000Z',
      },
    }
    writerMocks.loadApp.mockReset()
    writerMocks.loadApp.mockResolvedValue({ data: pendingApp, error: null })
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    writerMocks.sendOnboardingEvent.mockClear()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    })
    const clipboardWrite = vi.fn(async () => undefined)
    const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite },
    })
    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false, setupAppId: pendingApp.app_id })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-setup-cli"]')).not.toBeNull())
      await vi.waitFor(() => expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('app:onboarding_ready', {
        app_id: pendingApp.app_id,
        org_id: pendingApp.owner_org,
      }))
      expect(clipboardWrite).not.toHaveBeenCalled()
      expect(writerMocks.sendOnboardingEvent.mock.calls.filter(([event]) => event === 'app:onboarding_ready')).toHaveLength(1)
    }
    finally {
      app.unmount()
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
      if (clipboardDescriptor)
        Object.defineProperty(navigator, 'clipboard', clipboardDescriptor)
      else
        Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('tracks todo_list channel dialog events under setup', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const showModalOriginal = HTMLDialogElement.prototype.showModal
    const closeOriginal = HTMLDialogElement.prototype.close
    HTMLDialogElement.prototype.showModal = function showModalMock() {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function closeMock() {
      this.removeAttribute('open')
    }

    writerMocks.abTestAssignments = {}
    writerMocks.route.query = {}
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: 'user-todo-channel-analytics',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        profile_completed_at: '2026-10-20T10:00:00.000Z',
        app_id: 'com.example.todo-channel',
        final_step: 'setup',
        flow: 'existing_org',
        setup_stage: 'cli',
        status: 'in_progress',
        step: 'setup',
        updated_at: '2026-09-21T00:00:00.000Z',
      },
    }
    writerMocks.loadApp.mockReset()
    writerMocks.loadApp.mockResolvedValue({
      data: {
        android_store_url: null,
        app_id: 'com.example.todo-channel',
        existing_app: true,
        icon_url: null,
        ios_store_url: null,
        name: 'Todo Channel App',
        need_onboarding: true,
        onboarding: { setup: { todo_list_version: 3, steps: {} } },
        owner_org: 'test-org',
      },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    writerMocks.sendOnboardingEvent.mockClear()
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false })) })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false, setupAppId: 'com.example.todo-channel' })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-cli-step-add_channel"] button')).not.toBeNull())
      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-cli-step-add_channel"] button')!.click()
      await nextTick()
      await vi.waitFor(() => expect(container.querySelector('[data-test="setup-checklist-create-channel"]')).not.toBeNull())
      container.querySelector<HTMLButtonElement>('[data-test="setup-checklist-create-channel"]')!.click()
      await vi.waitFor(() => expect(document.body.querySelector('[data-test="resumed-channel-create"]')).not.toBeNull())
      document.body.querySelector<HTMLButtonElement>('[data-test="resumed-channel-create"]')!.click()
      await nextTick()

      const channelCalls = writerMocks.sendOnboardingEvent.mock.calls.filter(([event]) => event.startsWith('onboarding_channel_'))
      expect(channelCalls.map(([event]) => event)).toEqual([
        'onboarding_channel_flow_opened',
        'onboarding_channel_stage_continued',
        'onboarding_channel_flow_closed',
      ])
      for (const [, properties] of channelCalls) {
        expect(properties).toMatchObject({
          channel_flow_origin: 'todo_list',
          step: 'setup',
          app_id: 'com.example.todo-channel',
        })
      }
    }
    finally {
      app.unmount()
      container.remove()
      HTMLDialogElement.prototype.showModal = showModalOriginal
      HTMLDialogElement.prototype.close = closeOriginal
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it.each([
    ['showChecklist revisit', true, {
      profile_completed_at: '2026-10-20T10:00:00.000Z',
      app_id: 'com.example.todo-channel',
      final_step: 'setup',
      flow: 'existing_org',
      setup_stage: 'cli',
      status: 'in_progress',
      step: 'setup',
      updated_at: '2026-09-21T00:00:00.000Z',
    }],
    ['completed onboarding user', false, {
      profile_completed_at: '2026-10-20T10:00:00.000Z',
      app_id: 'com.example.todo-channel',
      completed_at: '2026-10-21T00:00:00.000Z',
      final_step: 'setup',
      flow: 'existing_org',
      setup_stage: 'cli',
      status: 'completed',
      step: 'setup',
      updated_at: '2026-10-21T00:00:00.000Z',
    }],
  ] as const)('still emits todo_list channel dialog telemetry on %s when progressTracker is null without emitting step views', async (_label, showChecklist, savedOnboarding) => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const showModalOriginal = HTMLDialogElement.prototype.showModal
    const closeOriginal = HTMLDialogElement.prototype.close
    HTMLDialogElement.prototype.showModal = function showModalMock() {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function closeMock() {
      this.removeAttribute('open')
    }

    writerMocks.abTestAssignments = {}
    writerMocks.route.query = {}
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: 'user-channel-standalone',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: savedOnboarding,
    }
    writerMocks.loadApp.mockReset()
    writerMocks.loadApp.mockResolvedValue({
      data: {
        android_store_url: null,
        app_id: 'com.example.todo-channel',
        existing_app: true,
        icon_url: null,
        ios_store_url: null,
        name: 'Todo Channel App',
        need_onboarding: true,
        onboarding: { setup: { todo_list_version: 3, steps: {} } },
        owner_org: 'test-org',
      },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    writerMocks.sendOnboardingEvent.mockClear()
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false })) })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(AppOnboardingFlow, {
      onboarding: true,
      preOrg: false,
      setupAppId: 'com.example.todo-channel',
      showChecklist,
    })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-cli-step-add_channel"] button')).not.toBeNull())
      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-cli-step-add_channel"] button')!.click()
      await nextTick()
      await vi.waitFor(() => expect(container.querySelector('[data-test="setup-checklist-create-channel"]')).not.toBeNull())
      container.querySelector<HTMLButtonElement>('[data-test="setup-checklist-create-channel"]')!.click()
      await vi.waitFor(() => expect(document.body.querySelector('[data-test="resumed-channel-create"]')).not.toBeNull())
      document.body.querySelector<HTMLButtonElement>('[data-test="resumed-channel-create"]')!.click()
      await nextTick()

      const channelCalls = writerMocks.sendOnboardingEvent.mock.calls.filter(([event]) => event.startsWith('onboarding_channel_'))
      expect(channelCalls.map(([event]) => event)).toEqual([
        'onboarding_channel_flow_opened',
        'onboarding_channel_stage_continued',
        'onboarding_channel_flow_closed',
      ])
      for (const [, properties] of channelCalls) {
        expect(properties).toMatchObject({
          channel_flow_origin: 'todo_list',
          step: 'setup',
          app_id: 'com.example.todo-channel',
        })
      }
      expect(writerMocks.sendOnboardingEvent.mock.calls.some(([event]) => event === 'onboarding_step_viewed')).toBe(false)
    }
    finally {
      app.unmount()
      container.remove()
      HTMLDialogElement.prototype.showModal = showModalOriginal
      HTMLDialogElement.prototype.close = closeOriginal
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('emits existing_org app-id/creation telemetry and uploads inline store icons without fetch when onboarding is completed', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const fetchMock = vi.fn(() => {
      throw new Error('CSP blocked fetch(data:...)')
    })

    const draftUserId = 'user-existing-org-telemetry'
    writerMocks.abTestAssignments = {}
    writerMocks.route.query = { mode: 'manual', appIdConflict: '1' }
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: draftUserId,
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        profile_completed_at: '2026-10-20T10:00:00.000Z',
        completed_at: '2026-10-21T00:00:00.000Z',
        flow: 'pre_org',
        status: 'completed',
        step: 'setup',
        updated_at: '2026-10-21T00:00:00.000Z',
      },
    }
    window.sessionStorage.setItem(`capgo:onboarding-app-draft:${draftUserId}`, JSON.stringify({
      appName: 'Second App',
      appId: 'com.acme.taken',
      existingApp: true,
      existingAppSetup: 'manual',
      storeUrl: '',
      importedStoreAppId: '',
      iosStoreUrl: null,
      androidStoreUrl: null,
      iconDataUrl: null,
      storeIconDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      storeScreenshotUrl: null,
    }))
    writerMocks.loadApp.mockReset()
    writerMocks.loadApp.mockResolvedValue({
      data: {
        android_store_url: null,
        app_id: 'com.acme.taken.app',
        existing_app: true,
        icon_url: 'org/test-org/com.acme.taken.app/icon',
        ios_store_url: null,
        name: 'Second App',
        need_onboarding: true,
        onboarding: { setup: { todo_list_version: 3, steps: {} } },
        owner_org: 'test-org',
      },
      error: null,
    })
    writerMocks.storageUpload.mockClear()
    writerMocks.sendOnboardingEvent.mockClear()
    vi.stubGlobal('fetch', fetchMock)
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: false })) })

    const apiMock = vi.mocked(invokeCapgoApi)
    apiMock.mockImplementation(async (path: string) => {
      if (path === 'app') {
        return {
          data: {
            android_store_url: null,
            app_id: 'com.acme.taken.app',
            existing_app: true,
            icon_url: null,
            ios_store_url: null,
            name: 'Second App',
            need_onboarding: true,
            onboarding: { setup: { todo_list_version: 3, steps: {} } },
            owner_org: 'test-org',
          },
          error: null,
        }
      }
      return { data: { assignments: writerMocks.abTestAssignments }, error: null }
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(AppOnboardingFlow, { onboarding: false, preOrg: false })
    app.config.warnHandler = () => undefined

    try {
      app.mount(container)
      await vi.waitFor(() => expect(container.querySelector('output[for="app-onboarding-app-id"]')).not.toBeNull())

      const suggestionButton = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('com.acme.taken.app'))
      expect(suggestionButton).toBeDefined()
      suggestionButton!.click()
      await nextTick()

      // Finish before the one-second field debounce can fire.
      vi.useFakeTimers()
      writerMocks.router.replace.mockClear()
      const appIdInput = container.querySelector<HTMLInputElement>('#app-onboarding-app-id')!
      appIdInput.value = 'com.acme.taken.app'
      appIdInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()

      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-continue"]')!.click()
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      container.querySelector<HTMLButtonElement>('[data-test="app-onboarding-continue"]')!.click()

      await vi.waitFor(() => expect(writerMocks.storageUpload).toHaveBeenCalledOnce())
      await vi.waitFor(() => expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_app_creation_succeeded', expect.anything()))

      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledOnce())
      const appIdEvents = () => writerMocks.sendOnboardingEvent.mock.calls.filter(([name]) => name === 'onboarding_app_id_entered')
      expect(appIdEvents()).toEqual([['onboarding_app_id_entered', expect.objectContaining({
        flow: 'existing_org',
        step: 'app_name',
        field_length: 'com.acme.taken.app'.length,
      })]])
      const eventIndex = writerMocks.sendOnboardingEvent.mock.calls.indexOf(appIdEvents()[0])
      expect(writerMocks.sendOnboardingEvent.mock.invocationCallOrder[eventIndex]).toBeLessThan(writerMocks.router.replace.mock.invocationCallOrder[0])
      await vi.advanceTimersByTimeAsync(1_000)
      expect(appIdEvents()).toHaveLength(1)

      expect(fetchMock).not.toHaveBeenCalled()
      expect(writerMocks.storageUpload).toHaveBeenCalledWith(
        'org/test-org/com.acme.taken.app/icon',
        expect.any(File),
        expect.objectContaining({ contentType: 'image/png', upsert: true }),
      )
      expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_app_id_suggestion_selected', expect.objectContaining({
        flow: 'existing_org',
        app_id_source: 'manual',
      }))
      expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_app_creation_started', expect.objectContaining({
        flow: 'existing_org',
        app_id_source: 'manual',
        icon_source: 'store',
      }))
      expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_app_icon_uploaded', expect.objectContaining({
        flow: 'existing_org',
        icon_source: 'store',
      }))
      expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_app_creation_succeeded', expect.objectContaining({
        flow: 'existing_org',
        app_id_source: 'manual',
        icon_source: 'store',
      }))
      expect(writerMocks.sendOnboardingEvent.mock.calls.some(([event]) => event === 'onboarding_step_viewed')).toBe(false)
    }
    finally {
      app.unmount()
      vi.useRealTimers()
      container.remove()
      clearOnboardingAppDraft(draftUserId)
      apiMock.mockImplementation(async () => ({ data: { assignments: writerMocks.abTestAssignments }, error: null }))
      vi.unstubAllGlobals()
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('omits About you from the stepper and hides Back to About you on phones that skipped /onboarding/name while keeping analytics step indices intact', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrganization = writerMocks.organization.currentOrganization
    const previousAssignments = writerMocks.abTestAssignments
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')

    writerMocks.route.query = {}
    writerMocks.organization.currentOrganization = null
    writerMocks.abTestAssignments = {}
    writerMocks.router.replace.mockClear()
    writerMocks.sendOnboardingEvent.mockClear()
    writerMocks.replaceUserOnboardingIfUnchanged.mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    })

    // Phone without completed profile skips /onboarding/name and omits the About you step + Back button.
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    writerMocks.main.user = {
      id: 'user-phone-skip-name',
      image_url: 'avatar.png',
      first_name: '',
      last_name: '',
      onboarding: { version: 6 },
    }
    const phoneContainer = document.createElement('div')
    const phoneApp = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    phoneApp.config.warnHandler = () => undefined
    try {
      phoneApp.mount(phoneContainer)
      await vi.waitFor(() => expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_step_viewed', expect.objectContaining({ step: 'intent' })))
      expect(writerMocks.router.replace).not.toHaveBeenCalledWith(expect.objectContaining({ path: '/onboarding/name' }))
      const phoneSteps = [...phoneContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
      expect(phoneSteps.some(text => text.includes('unified-onboarding-step-about-you'))).toBe(false)
      expect(phoneSteps[0]).toContain('unified-onboarding-step-intent')
      expect(phoneContainer.querySelector('[data-test="app-onboarding-back-profile"]')).toBeNull()
      // Analytics version 6 keeps canonical step indices (intent is index 1, after name).
      expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_step_viewed', expect.objectContaining({
        step: 'intent',
        step_index: 1,
        onboarding_version: 6,
      }))
      // Persists profile_skipped_name_gate so account settings allow blank names until filled.
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls.some(
        call => call[2] && typeof call[2] === 'object' && (call[2] as Record<string, unknown>).profile_skipped_name_gate === true,
      )).toBe(true))
    }
    finally {
      phoneApp.unmount()
      phoneContainer.remove()
      vi.unstubAllGlobals()
    }

    // Desktop with completed profile retains About you in the stepper and the Back to About you button.
    writerMocks.sendOnboardingEvent.mockClear()
    writerMocks.main.user = {
      id: 'user-desktop-with-name',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: { version: 6, profile_completed_at: '2026-12-14T12:00:00Z' },
    }
    const desktopContainer = document.createElement('div')
    const desktopApp = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    desktopApp.config.warnHandler = () => undefined
    try {
      desktopApp.mount(desktopContainer)
      await vi.waitFor(() => expect(writerMocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_step_viewed', expect.objectContaining({ step: 'intent' })))
      const desktopSteps = [...desktopContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
      expect(desktopSteps[0]).toContain('unified-onboarding-step-about-you')
      expect(desktopContainer.querySelector('[data-test="app-onboarding-back-profile"]')).not.toBeNull()
    }
    finally {
      desktopApp.unmount()
      desktopContainer.remove()
      writerMocks.main.user = previousUser
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrganization
      writerMocks.abTestAssignments = previousAssignments
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('clears retired publish intent when resuming a legacy pre-org draft at the goal step', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.dialog.openDialog.mockClear()
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
      data: { ...writerMocks.main.user, onboarding },
      error: null,
    }))
    writerMocks.main.user = {
      id: 'user-legacy-publish-resume',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'publish_app_question',
        intent: 'publish',
        updated_at: '2026-12-14T12:00:00Z',
      },
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls.some(
        call => call[2] && typeof call[2] === 'object'
          && (call[2] as Record<string, unknown>).step === 'intent'
          && (call[2] as Record<string, unknown>).intent === undefined,
      )).toBe(true))
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-continue-intent"]')).not.toBeNull())
      const continueBtn = container.querySelector('[data-test="app-onboarding-continue-intent"]') as HTMLButtonElement
      expect(continueBtn.disabled).toBe(true)

      const builderOption = container.querySelector('[data-test="onboarding-intent-builder"]') as HTMLButtonElement
      builderOption.click()
      await nextTick()
      expect(continueBtn.disabled).toBe(false)

      continueBtn.click()
      await vi.waitFor(() => expect(writerMocks.replaceUserOnboardingIfUnchanged.mock.calls.some(
        call => call[2] && typeof call[2] === 'object' && (call[2] as Record<string, unknown>).intent === 'builder',
      )).toBe(true))
    }
    finally {
      app.unmount()
      container.remove()
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('retains clearIntent through the mount fallback write when the initial resume cleanup fails', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.dialog.openDialog.mockClear()
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
    let attempts = 0
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
      attempts += 1
      if (attempts === 1)
        return { data: null, error: new Error('initial clearIntent write failed') }
      return {
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }
    })
    writerMocks.main.user = {
      id: 'user-legacy-publish-retry',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'publish_app_question',
        intent: 'publish',
        updated_at: '2026-12-14T12:00:00Z',
      },
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(attempts).toBeGreaterThanOrEqual(2))
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-continue-intent"]')).not.toBeNull())
      // First persisted write (the mount fallback after attempt 1 failed) must NOT resurrect intent: 'publish'.
      expect(writerMocks.main.user.onboarding).toMatchObject({ step: 'intent' })
      expect(writerMocks.main.user.onboarding).not.toHaveProperty('intent')
      const continueBtn = container.querySelector('[data-test="app-onboarding-continue-intent"]') as HTMLButtonElement
      expect(continueBtn.disabled).toBe(true)
    }
    finally {
      app.unmount()
      container.remove()
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it.each([
    'immediate_miss_setup',
    'retry_miss_setup',
    'immediate_miss_intent',
    'retry_miss_intent',
  ] as const)(
    'aborts retired-intent cleanup without overwriting newer progress (%s)',
    async (scenario) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const isIntentScenario = scenario === 'immediate_miss_intent' || scenario === 'retry_miss_intent'
      const isRetryScenario = scenario === 'retry_miss_setup' || scenario === 'retry_miss_intent'
      const freshOnboarding = isIntentScenario
        ? {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'pre_org',
            status: 'in_progress',
            step: 'intent',
            intent: 'builder',
            updated_at: '2026-12-14T12:01:00Z',
          }
        : {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'pre_org',
            status: 'in_progress',
            step: 'setup',
            intent: 'builder',
            setup_stage: 'cli',
            app_id: 'com.foo.bar',
            app_name: 'Foo',
            updated_at: '2026-12-14T12:01:00Z',
          }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockResolvedValue({
        data: { onboarding: freshOnboarding },
        error: null,
      })
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (isRetryScenario && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if ((expectedOnboarding as Record<string, unknown>).intent === 'publish')
          return { data: null, error: null }
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-legacy-publish-${scenario}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'publish_app_question',
          intent: 'publish',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.refreshUser).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(freshOnboarding))
        if (isIntentScenario) {
          await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-continue-intent"]')).not.toBeNull())
          // Let mount's finally flush to confirm the stale mount flush is skipped.
          await nextTick()
          await nextTick()
          expect(attempts).toBe(isRetryScenario ? 2 : 1)
          const continueBtn = container.querySelector('[data-test="app-onboarding-continue-intent"]') as HTMLButtonElement
          expect(continueBtn.disabled).toBe(false)
          expect(writerMocks.router.replace).not.toHaveBeenCalled()

          // Subsequent explicit user choice MUST still persist (not blocked by conflict barrier).
          const otaOption = container.querySelector('[data-test="onboarding-intent-ota"]') as HTMLButtonElement
          otaOption.click()
          await nextTick()
          continueBtn.click()
          await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toMatchObject({ step: 'details', intent: 'ota' }))
        }
        else {
          await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/com.foo.bar/getting-started?conflictResume=1'))
          expect(attempts).toBe(isRetryScenario ? 2 : 1)
        }
      }
      finally {
        app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each(['intent', 'publish_app_question'] as const)(
    'clears retired publish intent and keeps saving for an unchanged legacy draft that already has an app_id (%s)',
    async (step) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      writerMocks.refreshUser.mockReset()
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => ({
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }))
      writerMocks.main.user = {
        id: `user-legacy-app-id-${step}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step,
          intent: 'publish',
          app_id: 'com.foo.bar',
          app_name: 'Foo',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toMatchObject({
          step: 'intent',
          app_id: 'com.foo.bar',
          app_name: 'Foo',
        }))
        expect(writerMocks.main.user.onboarding).not.toHaveProperty('intent')
        expect(writerMocks.refreshUser).not.toHaveBeenCalled()

        const builderOption = container.querySelector('[data-test="onboarding-intent-builder"]') as HTMLButtonElement
        builderOption.click()
        await nextTick()
        const continueBtn = container.querySelector('[data-test="app-onboarding-continue-intent"]') as HTMLButtonElement
        expect(continueBtn.disabled).toBe(false)
        continueBtn.click()
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toMatchObject({
          step: 'details',
          intent: 'builder',
          app_id: 'com.foo.bar',
          app_name: 'Foo',
        }))
      }
      finally {
        app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each([
    'immediate_existing_org_setup',
    'retry_existing_org_setup',
    'immediate_existing_org_details',
    'retry_existing_org_details',
  ] as const)(
    'prevents unmount from overwriting a refreshed existing_org flow (%s)',
    async (scenario) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const isSetup = scenario.endsWith('_setup')
      const isRetry = scenario.startsWith('retry_')
      const serverOnboarding = isSetup
        ? {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'existing_org',
            status: 'in_progress',
            step: 'setup',
            intent: 'builder',
            setup_stage: 'cli',
            app_id: 'com.other.app',
            app_name: 'Other',
            updated_at: '2026-12-14T12:01:00Z',
          }
        : {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'existing_org',
            status: 'in_progress',
            step: 'details',
            app_name: 'Other',
            updated_at: '2026-12-14T12:01:00Z',
          }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockResolvedValue({
        data: { onboarding: serverOnboarding },
        error: null,
      })
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (isRetry && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if ((expectedOnboarding as Record<string, unknown>).intent === 'publish')
          return { data: null, error: null }
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-cross-flow-${scenario}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'intent',
          intent: 'publish',
          app_id: 'com.foo.bar',
          app_name: 'Foo',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.refreshUser).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(serverOnboarding))
        if (isSetup)
          await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/com.other.app/getting-started?conflictResume=1'))
        else
          await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/new?mode=manual&conflictResume=1'))
        const attemptsBeforeUnmount = attempts
        expect(attemptsBeforeUnmount).toBe(isRetry ? 2 : 1)
        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(attemptsBeforeUnmount)
        expect(writerMocks.main.user.onboarding).toEqual(serverOnboarding)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each(['edited_name', 'deleted_app_id'] as const)(
    'preserves refreshed server fields during retired-intent cleanup retry (%s)',
    async (variant) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const refreshedOnboarding = variant === 'edited_name'
        ? {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'pre_org',
            status: 'in_progress',
            step: 'intent',
            intent: 'publish',
            app_id: 'com.foo.bar',
            app_name: 'Edited',
            updated_at: '2026-12-14T12:01:00Z',
          }
        : {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'pre_org',
            status: 'in_progress',
            step: 'intent',
            intent: 'publish',
            app_name: 'Foo',
            updated_at: '2026-12-14T12:01:00Z',
          }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockResolvedValue({
        data: { onboarding: refreshedOnboarding },
        error: null,
      })
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (attempts === 1 && (expectedOnboarding as Record<string, unknown>).app_name === 'Foo' && (expectedOnboarding as Record<string, unknown>).app_id === 'com.foo.bar')
          return { data: null, error: null }
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-retired-refresh-${variant}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'intent',
          intent: 'publish',
          app_id: 'com.foo.bar',
          app_name: 'Foo',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.refreshUser).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(attempts).toBe(2))
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).not.toHaveProperty('intent'))
        if (variant === 'edited_name') {
          expect(writerMocks.main.user.onboarding).toMatchObject({
            step: 'intent',
            app_id: 'com.foo.bar',
            app_name: 'Edited',
          })
        }
        else {
          expect(writerMocks.main.user.onboarding).toMatchObject({
            step: 'intent',
            app_name: 'Foo',
          })
          expect(writerMocks.main.user.onboarding).not.toHaveProperty('app_id')
        }
        await new Promise(resolve => setTimeout(resolve, 600))
        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(2)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each(['immediate', 'retry'] as const)(
    'does not emit passive debounce or unmount saves after adopting builder (%s)',
    async (mode) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const builderOnboarding = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'intent',
        intent: 'builder',
        updated_at: '2026-12-14T12:01:00Z',
      }
      let serverState: Record<string, unknown> = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'publish_app_question',
        intent: 'publish',
        updated_at: '2026-12-14T12:00:00Z',
      }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockImplementation(async () => ({
        data: { onboarding: serverState },
        error: null,
      }))
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (mode === 'retry' && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if (JSON.stringify(expectedOnboarding) !== JSON.stringify(serverState)) {
          serverState = builderOnboarding
          return { data: null, error: null }
        }
        serverState = onboarding as Record<string, unknown>
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-no-passive-${mode}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: { ...serverState },
      }
      // Make the first CAS miss happen against the advanced server state.
      serverState = builderOnboarding
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.refreshUser).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(builderOnboarding))
        const expectedAttempts = mode === 'retry' ? 2 : 1
        expect(attempts).toBe(expectedAttempts)

        // Advance server to setup during the 500ms debounce window with zero user interaction.
        const advancedSetup = {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'setup',
          intent: 'builder',
          app_id: 'com.advanced.app',
          app_name: 'Advanced',
          updated_at: '2026-12-14T12:02:00Z',
        }
        serverState = advancedSetup
        await new Promise(resolve => setTimeout(resolve, 600))
        expect(attempts).toBe(expectedAttempts)
        expect(serverState).toEqual(advancedSetup)

        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(expectedAttempts)
        expect(serverState).toEqual(advancedSetup)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each([
    ['immediate', 'debounce_ota'],
    ['retry', 'debounce_ota'],
    ['immediate', 'back_profile_unchanged'],
    ['retry', 'back_profile_unchanged'],
    ['immediate', 'back_profile_ota'],
    ['retry', 'back_profile_ota'],
  ] as const)(
    'does not overwrite a newer server setup on unmount after a clean save (%s / %s)',
    async (mode, action) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      writerMocks.router.push.mockClear()
      const builderOnboarding = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'intent',
        intent: 'builder',
        updated_at: '2026-12-14T12:01:00Z',
      }
      let serverState: Record<string, unknown> = builderOnboarding
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockImplementation(async () => ({
        data: { onboarding: serverState },
        error: null,
      }))
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (mode === 'retry' && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if (JSON.stringify(expectedOnboarding) !== JSON.stringify(serverState))
          return { data: null, error: null }
        serverState = onboarding as Record<string, unknown>
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-clean-unmount-${mode}-${action}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'publish_app_question',
          intent: 'publish',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.dialog.openDialog).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.refreshUser).toHaveBeenCalledTimes(1))
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(builderOnboarding))
        const adoptAttempts = attempts

        if (action === 'debounce_ota' || action === 'back_profile_ota') {
          const otaOption = await vi.waitFor(() => {
            const el = container.querySelector('[data-test="onboarding-intent-ota"]') as HTMLButtonElement | null
            expect(el).not.toBeNull()
            return el!
          })
          otaOption.click()
          await nextTick()
        }

        if (action === 'debounce_ota') {
          await vi.waitFor(() => expect(serverState).toMatchObject({ step: 'intent', intent: 'ota' }), { timeout: 2000 })
        }
        else {
          const backBtn = await vi.waitFor(() => {
            const el = container.querySelector('[data-test="app-onboarding-back-profile"]') as HTMLButtonElement | null
            expect(el).not.toBeNull()
            return el!
          })
          backBtn.click()
          await vi.waitFor(() => expect(writerMocks.router.push).toHaveBeenCalled())
          expect(serverState).toMatchObject({
            step: 'intent',
            intent: action === 'back_profile_ota' ? 'ota' : 'builder',
          })
        }

        expect(attempts).toBe(adoptAttempts + 1)
        const attemptsBeforeUnmount = attempts

        const advancedSetup = {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'setup',
          intent: 'builder',
          app_id: 'com.advanced.app',
          app_name: 'Advanced',
          updated_at: '2026-12-14T12:05:00Z',
        }
        serverState = advancedSetup
        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(attemptsBeforeUnmount)
        expect(serverState).toEqual(advancedSetup)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.router.push.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it('still flushes a genuinely unsaved edit on unmount after adopting builder', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.dialog.openDialog.mockClear()
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
    writerMocks.router.replace.mockClear()
    const builderOnboarding = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'intent',
      intent: 'builder',
      updated_at: '2026-12-14T12:01:00Z',
    }
    let serverState: Record<string, unknown> = builderOnboarding
    writerMocks.refreshUser.mockReset().mockImplementation(async () => ({
      data: { onboarding: serverState },
      error: null,
    }))
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
      if (JSON.stringify(expectedOnboarding) !== JSON.stringify(serverState))
        return { data: null, error: null }
      serverState = onboarding as Record<string, unknown>
      return {
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }
    })
    writerMocks.main.user = {
      id: 'user-dirty-unmount-after-adopt',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'publish_app_question',
        intent: 'publish',
        updated_at: '2026-12-14T12:00:00Z',
      },
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    let unmounted = false
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(builderOnboarding))
      const otaOption = await vi.waitFor(() => {
        const el = container.querySelector('[data-test="onboarding-intent-ota"]') as HTMLButtonElement | null
        expect(el).not.toBeNull()
        return el!
      })
      otaOption.click()
      await nextTick()
      // Unmount immediately before the 500ms debounce timer fires -> MUST flush ota.
      app.unmount()
      unmounted = true
      await vi.waitFor(() => expect(serverState).toMatchObject({ step: 'intent', intent: 'ota' }))
    }
    finally {
      if (!unmounted)
        app.unmount()
      container.remove()
      writerMocks.refreshUser.mockReset()
      writerMocks.router.replace.mockClear()
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it.each([
    ['immediate', 'advance_to_setup'],
    ['retry', 'advance_to_setup'],
    ['immediate', 'revert_to_builder'],
    ['retry', 'revert_to_builder'],
  ] as const)(
    'serializes exit diff check behind a deferred in-flight save (%s / %s)',
    async (mode, outcome) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const builderOnboarding = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'intent',
        intent: 'builder',
        updated_at: '2026-12-14T12:01:00Z',
      }
      let serverState: Record<string, unknown> = builderOnboarding
      let attempts = 0
      let resolveDeferred!: (value: { data: unknown, error: null }) => void
      let otaStarted!: () => void
      const otaStartedPromise = new Promise<void>((resolve) => {
        otaStarted = resolve
      })
      const deferredResponse = new Promise<{ data: unknown, error: null }>((resolve) => {
        resolveDeferred = resolve
      })

      writerMocks.refreshUser.mockReset().mockImplementation(async () => ({
        data: { onboarding: serverState },
        error: null,
      }))
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (mode === 'retry' && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if (JSON.stringify(expectedOnboarding) !== JSON.stringify(serverState))
          return { data: null, error: null }
        const payload = onboarding as Record<string, unknown>
        if (payload.intent === 'ota') {
          serverState = payload
          otaStarted()
          return await deferredResponse
        }
        serverState = payload
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-deferred-unmount-${mode}-${outcome}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'publish_app_question',
          intent: 'publish',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(builderOnboarding))
        const otaOption = await vi.waitFor(() => {
          const el = container.querySelector('[data-test="onboarding-intent-ota"]') as HTMLButtonElement | null
          expect(el).not.toBeNull()
          return el!
        })
        otaOption.click()
        await nextTick()
        await otaStartedPromise
        const otaPayload = serverState
        const attemptsWhenOtaCommitted = attempts

        if (outcome === 'advance_to_setup') {
          serverState = {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'pre_org',
            status: 'in_progress',
            step: 'setup',
            intent: 'builder',
            app_id: 'com.advanced.app',
            app_name: 'Advanced',
            updated_at: '2026-12-14T12:05:00Z',
          }
        }
        else {
          const builderOption = container.querySelector('[data-test="onboarding-intent-builder"]') as HTMLButtonElement
          builderOption.click()
          await nextTick()
        }

        app.unmount()
        unmounted = true
        resolveDeferred({
          data: { ...writerMocks.main.user, onboarding: otaPayload },
          error: null,
        })
        await new Promise(resolve => setTimeout(resolve, 25))

        if (outcome === 'advance_to_setup') {
          expect(attempts).toBe(attemptsWhenOtaCommitted)
          expect(serverState).toMatchObject({ step: 'setup', app_id: 'com.advanced.app' })
        }
        else {
          await vi.waitFor(() => expect(serverState).toMatchObject({ step: 'intent', intent: 'builder' }))
          expect(attempts).toBe(attemptsWhenOtaCommitted + 1)
        }
      }
      finally {
        resolveDeferred({
          data: { ...writerMocks.main.user, onboarding: serverState },
          error: null,
        })
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each(['immediate', 'retry'] as const)(
    'routes a refreshed completed record to /apps without writing (%s)',
    async (mode) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const completedOnboarding = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'completed',
        step: 'setup',
        app_id: 'com.done.app',
        completed_at: '2026-12-14T12:02:00Z',
        updated_at: '2026-12-14T12:02:00Z',
      }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockResolvedValue({
        data: { onboarding: completedOnboarding },
        error: null,
      })
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (mode === 'retry' && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if ((expectedOnboarding as Record<string, unknown>).intent === 'publish')
          return { data: null, error: null }
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-completed-conflict-${mode}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'publish_app_question',
          intent: 'publish',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(completedOnboarding))
        await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/apps?conflictResume=1'))
        const attemptsBeforeUnmount = attempts
        expect(attemptsBeforeUnmount).toBe(mode === 'retry' ? 2 : 1)
        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(attemptsBeforeUnmount)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each(['immediate', 'retry'] as const)(
    'renders actionable recovery instead of a permanent spinner when a guard redirects back (%s)',
    async (mode) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const previousCurrentRoute = (writerMocks.router as { currentRoute?: unknown }).currentRoute
      const previousReplaceImpl = writerMocks.router.replace.getMockImplementation()
      const currentRoute = ref({ path: '/onboarding/app', query: {} as Record<string, string> })
      ;(writerMocks.router as { currentRoute?: unknown }).currentRoute = currentRoute
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear().mockImplementation(async (target: unknown) => {
        if (target === '/app/new?mode=manual&conflictResume=1')
          currentRoute.value = { path: '/onboarding/app', query: { to: '/app/new?mode=manual&conflictResume=1' } }
        return undefined
      })
      const existingOrgDetails = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'existing_org',
        status: 'in_progress',
        step: 'details',
        app_name: 'Other',
        updated_at: '2026-12-14T12:01:00Z',
      }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockResolvedValue({
        data: { onboarding: existingOrgDetails },
        error: null,
      })
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if (mode === 'retry' && attempts === 1)
          return { data: null, error: new Error('initial clearRetiredIntent write failed') }
        if ((expectedOnboarding as Record<string, unknown>).intent === 'publish')
          return { data: null, error: null }
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-guard-bounce-${mode}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'intent',
          intent: 'publish',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/new?mode=manual&conflictResume=1'))
        await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
        const retryButton = container.querySelector('[data-test="onboarding-conflict-recovery-retry"]') as HTMLButtonElement | null
        const appsButton = container.querySelector('[data-test="onboarding-conflict-recovery-apps"]') as HTMLButtonElement | null
        expect(retryButton).not.toBeNull()
        expect(appsButton).not.toBeNull()
        expect(container.querySelector('.animate-spin')).toBeNull()
        const attemptsBeforeUnmount = attempts
        expect(attemptsBeforeUnmount).toBe(mode === 'retry' ? 2 : 1)
        retryButton!.click()
        await vi.waitFor(() => expect(writerMocks.router.replace.mock.calls.filter(call => call[0] === '/app/new?mode=manual&conflictResume=1')).toHaveLength(2))
        await nextTick()
        expect(container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull()
        expect(container.querySelector('[data-test="onboarding-intent-ota"]')).toBeNull()
        appsButton!.click()
        await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/apps?conflictResume=1'))
        expect(attempts).toBe(attemptsBeforeUnmount)
        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(attemptsBeforeUnmount)
        expect(writerMocks.main.user.onboarding).toEqual(existingOrgDetails)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockReset()
        if (previousReplaceImpl)
          writerMocks.router.replace.mockImplementation(previousReplaceImpl)
        else
          writerMocks.router.replace.mockImplementation(async (..._args: unknown[]) => undefined)
        ;(writerMocks.router as { currentRoute?: unknown }).currentRoute = previousCurrentRoute
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it('hydrates existing_org draft on /app/new?mode=manual&conflictResume=1 without passive writes until edit, while keeping ordinary /app/new blank', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrg = writerMocks.organization.currentOrganization
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const savedExistingOrg = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      details_step: 'name',
      app_name: 'Other',
      updated_at: '2026-12-14T12:01:00Z',
    }
    let attempts = 0
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
      attempts += 1
      return {
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }
    })
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: 'user-conflict-resume-existing-org',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: savedExistingOrg,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    // 1. Conflict-handoff mount preserves app_name with zero passive writes.
    writerMocks.route.query = { mode: 'manual', conflictResume: '1' }
    const container1 = document.createElement('div')
    const app1 = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false })
    app1.config.warnHandler = () => undefined
    try {
      app1.mount(container1)
      const nameInput = await vi.waitFor(() => {
        const el = container1.querySelector('[data-test="app-onboarding-name"]') as HTMLInputElement | null
        expect(el).not.toBeNull()
        return el!
      })
      expect(nameInput.value).toBe('Other')
      await new Promise(resolve => setTimeout(resolve, 600))
      expect(attempts).toBe(0)
      app1.unmount()
      await nextTick()
      expect(attempts).toBe(0)
      expect(writerMocks.main.user.onboarding).toEqual(savedExistingOrg)
    }
    finally {
      app1.unmount()
      container1.remove()
    }

    // 2. Editing after conflict-handoff hydration persists the user's change on unmount.
    const container2 = document.createElement('div')
    const app2 = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false })
    app2.config.warnHandler = () => undefined
    try {
      app2.mount(container2)
      const nameInput = await vi.waitFor(() => {
        const el = container2.querySelector('[data-test="app-onboarding-name"]') as HTMLInputElement | null
        expect(el).not.toBeNull()
        return el!
      })
      expect(nameInput.value).toBe('Other')
      nameInput.value = 'Edited Other'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      app2.unmount()
      await vi.waitFor(() => expect(attempts).toBe(1))
      expect(writerMocks.main.user.onboarding).toMatchObject({ app_name: 'Edited Other' })
    }
    finally {
      app2.unmount()
      container2.remove()
    }

    // 3. Ordinary /app/new still starts with a blank app name.
    writerMocks.route.query = {}
    writerMocks.main.user = {
      ...writerMocks.main.user,
      onboarding: savedExistingOrg,
    }
    const container3 = document.createElement('div')
    const app3 = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false })
    app3.config.warnHandler = () => undefined
    try {
      app3.mount(container3)
      const nameInput = await vi.waitFor(() => {
        const el = container3.querySelector('[data-test="app-onboarding-name"]') as HTMLInputElement | null
        expect(el).not.toBeNull()
        return el!
      })
      expect(nameInput.value).toBe('')
    }
    finally {
      app3.unmount()
      container3.remove()
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrg
      writerMocks.main.user = previousUser
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('hydrates pre_org draft on /onboarding/app?conflictResume=1 without resume dialog or passive writes', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const savedPreOrg = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'details',
      details_step: 'name',
      intent: 'builder',
      app_name: 'PreOrgApp',
      updated_at: '2026-12-14T12:01:00Z',
    }
    let attempts = 0
    writerMocks.dialog.openDialog.mockClear()
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
      attempts += 1
      return {
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }
    })
    writerMocks.route.query = { conflictResume: '1' }
    writerMocks.main.user = {
      id: 'user-conflict-resume-pre-org',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: savedPreOrg,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      const nameInput = await vi.waitFor(() => {
        const el = container.querySelector('[data-test="app-onboarding-name"]') as HTMLInputElement | null
        expect(el).not.toBeNull()
        return el!
      })
      expect(nameInput.value).toBe('PreOrgApp')
      expect(writerMocks.dialog.openDialog).not.toHaveBeenCalled()
      await new Promise(resolve => setTimeout(resolve, 600))
      expect(attempts).toBe(0)
      app.unmount()
      await nextTick()
      expect(attempts).toBe(0)
      expect(writerMocks.main.user.onboarding).toEqual(savedPreOrg)
    }
    finally {
      app.unmount()
      container.remove()
      writerMocks.route.query = previousRouteQuery
      writerMocks.main.user = previousUser
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('skips redundant mount save after first-attempt retired-intent cleanup succeeds while response is held', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.dialog.openDialog.mockClear()
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
    let attempts = 0
    let serverState: Record<string, unknown> = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'publish_app_question',
      intent: 'publish',
      updated_at: '2026-12-14T12:00:00Z',
    }
    let cleanupPayload: Record<string, unknown> | null = null
    let signalCleanupStarted!: () => void
    const cleanupStartedPromise = new Promise<void>((resolve) => {
      signalCleanupStarted = resolve
    })
    let releaseCleanupResponse!: (value: { data: unknown, error: unknown }) => void
    const cleanupResponsePromise = new Promise<{ data: unknown, error: unknown }>((resolve) => {
      releaseCleanupResponse = resolve
    })
    writerMocks.refreshUser.mockReset().mockImplementation(async () => ({
      data: { onboarding: serverState },
      error: null,
    }))
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
      attempts += 1
      if (JSON.stringify(expectedOnboarding) !== JSON.stringify(serverState))
        return { data: null, error: null }
      serverState = onboarding as Record<string, unknown>
      if (attempts === 1) {
        cleanupPayload = serverState
        signalCleanupStarted()
        return cleanupResponsePromise
      }
      return {
        data: { ...writerMocks.main.user, onboarding: serverState },
        error: null,
      }
    })
    writerMocks.main.user = {
      id: 'user-held-cleanup-response',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: serverState,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    let unmounted = false
    try {
      app.mount(container)
      await cleanupStartedPromise
      serverState = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'setup',
        intent: 'builder',
        app_id: 'com.advanced.app',
        app_name: 'Advanced',
        updated_at: '2026-12-14T12:05:00Z',
      }
      releaseCleanupResponse({
        data: { ...writerMocks.main.user, onboarding: cleanupPayload },
        error: null,
      })
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-continue-intent"]')).not.toBeNull())
      await new Promise(resolve => setTimeout(resolve, 50))
      expect(attempts).toBe(1)
      app.unmount()
      unmounted = true
      await nextTick()
      expect(attempts).toBe(1)
      expect(serverState).toMatchObject({ step: 'setup', app_id: 'com.advanced.app' })
    }
    finally {
      releaseCleanupResponse({
        data: { ...writerMocks.main.user, onboarding: serverState },
        error: null,
      })
      if (!unmounted)
        app.unmount()
      container.remove()
      writerMocks.refreshUser.mockReset()
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it.each(['install', 'choice'] as const)(
    'routes legacy existing_org %s records with app_id to Getting started on retired-intent conflict',
    async (step) => {
      const previousUser = writerMocks.main.user
      const previousDialogRole = writerMocks.dialog.lastButtonRole
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      writerMocks.dialog.openDialog.mockClear()
      writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      writerMocks.router.replace.mockClear()
      const legacyOnboarding = step === 'install'
        ? {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'existing_org',
            status: 'in_progress',
            step: 'install',
            final_step: 'install',
            setup_stage: 'cli',
            app_id: 'com.legacy.app',
            updated_at: '2026-12-14T12:01:00Z',
          }
        : {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'existing_org',
            status: 'in_progress',
            step: 'choice',
            app_id: 'com.legacy.app',
            updated_at: '2026-12-14T12:01:00Z',
          }
      let attempts = 0
      writerMocks.refreshUser.mockReset().mockResolvedValue({
        data: { onboarding: legacyOnboarding },
        error: null,
      })
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
        attempts += 1
        if ((expectedOnboarding as Record<string, unknown>).intent === 'publish')
          return { data: null, error: null }
        return {
          data: { ...writerMocks.main.user, onboarding },
          error: null,
        }
      })
      writerMocks.main.user = {
        id: `user-legacy-${step}-conflict`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          version: 6,
          profile_completed_at: '2026-12-14T12:00:00Z',
          flow: 'pre_org',
          status: 'in_progress',
          step: 'publish_app_question',
          intent: 'publish',
          updated_at: '2026-12-14T12:00:00Z',
        },
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
      app.config.warnHandler = () => undefined
      let unmounted = false
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.main.user.onboarding).toEqual(legacyOnboarding))
        await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/com.legacy.app/getting-started?conflictResume=1'))
        expect(writerMocks.router.replace).not.toHaveBeenCalledWith('/app/new?mode=manual&conflictResume=1')
        const attemptsBeforeUnmount = attempts
        expect(attemptsBeforeUnmount).toBe(1)
        app.unmount()
        unmounted = true
        await nextTick()
        expect(attempts).toBe(attemptsBeforeUnmount)
        expect(writerMocks.main.user.onboarding).toEqual(legacyOnboarding)
      }
      finally {
        if (!unmounted)
          app.unmount()
        container.remove()
        writerMocks.refreshUser.mockReset()
        writerMocks.router.replace.mockClear()
        writerMocks.main.user = previousUser
        writerMocks.dialog.lastButtonRole = previousDialogRole
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it.each(['install', 'choice'] as const)(
    'redirects direct /app/new?mode=manual&conflictResume=1 with legacy existing_org %s and app_id to Getting started without writing',
    async (step) => {
      const previousUser = writerMocks.main.user
      const previousRouteQuery = writerMocks.route.query
      const previousOrg = writerMocks.organization.currentOrganization
      const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
      const legacyOnboarding = step === 'install'
        ? {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'existing_org',
            status: 'in_progress',
            step: 'install',
            final_step: 'install',
            setup_stage: 'cli',
            app_id: 'com.legacy.app',
            updated_at: '2026-12-14T12:01:00Z',
          }
        : {
            version: 6,
            profile_completed_at: '2026-12-14T12:00:00Z',
            flow: 'existing_org',
            status: 'in_progress',
            step: 'choice',
            app_id: 'com.legacy.app',
            updated_at: '2026-12-14T12:01:00Z',
          }
      let attempts = 0
      writerMocks.router.replace.mockClear()
      writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
        attempts += 1
        return { data: { ...writerMocks.main.user, onboarding }, error: null }
      })
      writerMocks.route.query = { mode: 'manual', conflictResume: '1' }
      writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
      writerMocks.main.user = {
        id: `user-direct-legacy-${step}`,
        image_url: 'avatar.png',
        first_name: 'Example',
        last_name: 'User',
        onboarding: legacyOnboarding,
      }
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({
          addEventListener: vi.fn(),
          addListener: vi.fn(),
          matches: false,
          removeEventListener: vi.fn(),
          removeListener: vi.fn(),
        })),
      })

      const container = document.createElement('div')
      const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false })
      app.config.warnHandler = () => undefined
      try {
        app.mount(container)
        await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/com.legacy.app/getting-started?conflictResume=1'))
        app.unmount()
        await nextTick()
        expect(attempts).toBe(0)
        expect(writerMocks.main.user.onboarding).toEqual(legacyOnboarding)
      }
      finally {
        app.unmount()
        container.remove()
        writerMocks.router.replace.mockClear()
        writerMocks.route.query = previousRouteQuery
        writerMocks.organization.currentOrganization = previousOrg
        writerMocks.main.user = previousUser
        if (matchMediaDescriptor)
          Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
        else
          Reflect.deleteProperty(window, 'matchMedia')
      }
    },
  )

  it('redirects stale /app/new?mode=manual&conflictResume=1 to /onboarding/app?conflictResume=1 without writing when onboarding moved to pre_org', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousOrg = writerMocks.organization.currentOrganization
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const preOrgProgress = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'organization',
      intent: 'builder',
      org_name: 'NewOrg',
      updated_at: '2026-12-14T12:01:00Z',
    }
    let attempts = 0
    writerMocks.router.replace.mockClear()
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
      attempts += 1
      return { data: { ...writerMocks.main.user, onboarding }, error: null }
    })
    writerMocks.route.query = { mode: 'manual', conflictResume: '1' }
    writerMocks.organization.currentOrganization = { gid: 'test-org', name: 'Test Org' }
    writerMocks.main.user = {
      id: 'user-stale-existing-org-url',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: preOrgProgress,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: false })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/onboarding/app?conflictResume=1'))
      app.unmount()
      await nextTick()
      expect(attempts).toBe(0)
      expect(writerMocks.main.user.onboarding).toEqual(preOrgProgress)
    }
    finally {
      app.unmount()
      container.remove()
      writerMocks.router.replace.mockClear()
      writerMocks.route.query = previousRouteQuery
      writerMocks.organization.currentOrganization = previousOrg
      writerMocks.main.user = previousUser
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('redirects stale /onboarding/app?conflictResume=1 to /app/new?mode=manual&conflictResume=1 without writing when onboarding moved to existing_org', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const existingOrgProgress = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      app_name: 'Other',
      updated_at: '2026-12-14T12:01:00Z',
    }
    let attempts = 0
    writerMocks.router.replace.mockClear()
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
      attempts += 1
      return { data: { ...writerMocks.main.user, onboarding }, error: null }
    })
    writerMocks.route.query = { conflictResume: '1' }
    writerMocks.main.user = {
      id: 'user-stale-pre-org-url',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: existingOrgProgress,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/new?mode=manual&conflictResume=1'))
      app.unmount()
      await nextTick()
      expect(attempts).toBe(0)
      expect(writerMocks.main.user.onboarding).toEqual(existingOrgProgress)
    }
    finally {
      app.unmount()
      container.remove()
      writerMocks.router.replace.mockClear()
      writerMocks.route.query = previousRouteQuery
      writerMocks.main.user = previousUser
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('recomputes target route on Retry after a guard bounce when onboarding changes flow', async () => {
    const previousUser = writerMocks.main.user
    const previousDialogRole = writerMocks.dialog.lastButtonRole
    const previousCurrentRoute = (writerMocks.router as { currentRoute?: unknown }).currentRoute
    const previousReplaceImpl = writerMocks.router.replace.getMockImplementation()
    const currentRoute = ref({ path: '/onboarding/app', query: {} as Record<string, string> })
    ;(writerMocks.router as { currentRoute?: unknown }).currentRoute = currentRoute
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    writerMocks.dialog.openDialog.mockClear()
    writerMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
    writerMocks.router.replace.mockClear().mockImplementation(async (target: unknown) => {
      if (target === '/app/new?mode=manual&conflictResume=1')
        currentRoute.value = { path: '/onboarding/app', query: { to: '/app/new?mode=manual&conflictResume=1' } }
      return undefined
    })
    const existingOrgDetails = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      app_name: 'Other',
      updated_at: '2026-12-14T12:01:00Z',
    }
    const updatedPreOrg = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'organization',
      intent: 'builder',
      org_name: 'NewOrg',
      updated_at: '2026-12-14T12:02:00Z',
    }
    let attempts = 0
    writerMocks.refreshUser.mockReset().mockResolvedValue({
      data: { onboarding: existingOrgDetails },
      error: null,
    })
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, expectedOnboarding, onboarding) => {
      attempts += 1
      if ((expectedOnboarding as Record<string, unknown>).intent === 'publish')
        return { data: null, error: null }
      return {
        data: { ...writerMocks.main.user, onboarding },
        error: null,
      }
    })
    writerMocks.main.user = {
      id: 'user-retry-flow-change',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status: 'in_progress',
        step: 'publish_app_question',
        intent: 'publish',
        updated_at: '2026-12-14T12:00:00Z',
      },
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    let unmounted = false
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/new?mode=manual&conflictResume=1'))
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-conflict-recovery-retry"]')).not.toBeNull())
      const retryButton = container.querySelector('[data-test="onboarding-conflict-recovery-retry"]') as HTMLButtonElement
      writerMocks.main.user = { ...writerMocks.main.user, onboarding: updatedPreOrg }
      retryButton.click()
      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/apps?conflictResume=1'))
      expect(writerMocks.router.replace.mock.calls.filter(call => call[0] === '/app/new?mode=manual&conflictResume=1')).toHaveLength(1)
      expect(attempts).toBe(1)
      app.unmount()
      unmounted = true
      await nextTick()
      expect(attempts).toBe(1)
      expect(writerMocks.main.user.onboarding).toEqual(updatedPreOrg)
    }
    finally {
      if (!unmounted)
        app.unmount()
      container.remove()
      writerMocks.refreshUser.mockReset()
      writerMocks.router.replace.mockReset()
      if (previousReplaceImpl)
        writerMocks.router.replace.mockImplementation(previousReplaceImpl)
      else
        writerMocks.router.replace.mockImplementation(async (..._args: unknown[]) => undefined)
      ;(writerMocks.router as { currentRoute?: unknown }).currentRoute = previousCurrentRoute
      writerMocks.main.user = previousUser
      writerMocks.dialog.lastButtonRole = previousDialogRole
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('renders actionable recovery when pre-org setup redirect is blocked on /onboarding/app?conflictResume=1', async () => {
    const previousUser = writerMocks.main.user
    const previousRouteQuery = writerMocks.route.query
    const previousReplaceImpl = writerMocks.router.replace.getMockImplementation()
    const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const setupProgress = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'setup',
      final_step: 'setup',
      setup_stage: 'cli',
      app_id: 'com.blocked.app',
      updated_at: '2026-12-14T12:01:00Z',
    }
    let attempts = 0
    writerMocks.router.replace.mockClear().mockImplementation(async (..._args: unknown[]) => ({ type: 16 }))
    writerMocks.replaceUserOnboardingIfUnchanged.mockReset().mockImplementation(async (_userId, _expectedOnboarding, onboarding) => {
      attempts += 1
      return { data: { ...writerMocks.main.user, onboarding }, error: null }
    })
    writerMocks.route.query = { conflictResume: '1' }
    writerMocks.main.user = {
      id: 'user-blocked-pre-org-setup',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: setupProgress,
    }
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        addEventListener: vi.fn(),
        addListener: vi.fn(),
        matches: false,
        removeEventListener: vi.fn(),
        removeListener: vi.fn(),
      })),
    })

    const container = document.createElement('div')
    const app = createApp(AppOnboardingFlow, { onboarding: true, preOrg: true })
    app.config.warnHandler = () => undefined
    try {
      app.mount(container)
      await vi.waitFor(() => expect(writerMocks.router.replace).toHaveBeenCalledWith('/app/com.blocked.app/getting-started?conflictResume=1'))
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
      expect(container.querySelector('.animate-spin')).toBeNull()
      app.unmount()
      await nextTick()
      expect(attempts).toBe(0)
      expect(writerMocks.main.user.onboarding).toEqual(setupProgress)
    }
    finally {
      app.unmount()
      container.remove()
      writerMocks.router.replace.mockReset()
      if (previousReplaceImpl)
        writerMocks.router.replace.mockImplementation(previousReplaceImpl)
      else
        writerMocks.router.replace.mockImplementation(async (..._args: unknown[]) => undefined)
      writerMocks.route.query = previousRouteQuery
      writerMocks.main.user = previousUser
      if (matchMediaDescriptor)
        Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
      else
        Reflect.deleteProperty(window, 'matchMedia')
    }
  })
})
