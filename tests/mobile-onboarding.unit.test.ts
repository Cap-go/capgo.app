// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive } from 'vue'
import {
  buildAiChatLaunchUrls,
  buildDesktopHandoffUrl,
  buildDesktopMagicLinkRedirectUrl,
  buildMobileVibePrompt,
  deriveAppFromGithubOrName,
  deriveAppIdFromPlainName,
  isMobileMcpConnectedForOrg,
  parseGithubRepository,
  parseWebAppUrl,
  readMobileOnboardingState,
  sanitizeWebsitePreviewName,
  shouldKeepMobileVibeOnboardingOnAppPage,
  shouldShowMobileOnboardingPath,
  withMobileOnboardingState,
} from '../src/utils/mobileOnboarding'

const mocks = vi.hoisted(() => ({
  invokeCapgoApi: vi.fn(),
  getCapgoApiErrorCode: vi.fn(async () => null as string | null),
  checkPermissions: vi.fn(),
  appLookup: vi.fn(),
  userOnboardingPoll: vi.fn(),
  bundlePoll: vi.fn(),
  bundleMetaPoll: vi.fn(),
  buildPoll: vi.fn(),
  bundleFilters: vi.fn(),
  buildFilters: vi.fn(),
  appFilter: vi.fn().mockReturnThis(),
  createOnboardingAppWithFallbackIds: vi.fn(),
  requestConsoleCaptchaFallbackEmail: vi.fn(),
  sendOnboardingEvent: vi.fn(),
  replaceUserOnboardingWithRetry: vi.fn(),
  fetchOrganizations: vi.fn(),
  setCurrentOrganization: vi.fn(),
  routerPush: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  isNativePlatform: vi.fn(() => false),
  runtimeAppUrl: 'https://console.capgo.app',
  webOrigin: 'https://console.capgo.app',
}))

const mainState = reactive({
  user: {
    id: 'user-1',
    email: 'dev@example.com',
    first_name: 'Alex',
    onboarding: {} as Record<string, unknown>,
  },
  auth: {
    id: 'user-1',
    email: 'dev@example.com',
  },
})

const orgState = reactive({
  organizations: [] as Array<{ gid: string, name: string }>,
  currentOrganization: null as { gid: string, name: string } | null,
  upsertOrganizationApp: vi.fn(),
  fetchOrganizations: mocks.fetchOrganizations,
  setCurrentOrganization: mocks.setCurrentOrganization,
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.routerPush }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
  getCapgoApiErrorCode: mocks.getCapgoApiErrorCode,
}))

vi.mock('~/services/console', () => ({
  PROD_API_URL: 'https://api.capgo.app',
  useConsole: () => ({
    from: (table: string) => {
      if (table === 'users') {
        const chain = {
          eq: vi.fn(() => chain),
          maybeSingle: mocks.userOnboardingPoll,
        }
        return { select: () => chain }
      }
      if (table === 'app_versions') {
        const chain: Record<string, any> = {
          eq: vi.fn((col: string, val: unknown) => {
            mocks.bundleFilters('eq', col, val)
            return chain
          }),
          neq: vi.fn((col: string, val: unknown) => {
            mocks.bundleFilters('neq', col, val)
            return chain
          }),
          gt: vi.fn((col: string, val: unknown) => {
            mocks.bundleFilters('gt', col, val)
            return chain
          }),
          in: vi.fn((col: string, val: unknown) => {
            mocks.bundleFilters('in', col, val)
            return chain
          }),
          order: vi.fn(() => chain),
          limit: mocks.bundlePoll,
        }
        return { select: () => chain }
      }
      if (table === 'app_versions_meta') {
        const chain: Record<string, any> = {
          eq: vi.fn(() => chain),
          in: vi.fn(() => chain),
          gt: vi.fn(() => chain),
          limit: mocks.bundleMetaPoll,
        }
        return { select: () => chain }
      }
      if (table === 'build_requests') {
        const chain: Record<string, any> = {
          eq: vi.fn((col: string, val: unknown) => {
            mocks.buildFilters('eq', col, val)
            return chain
          }),
          in: vi.fn((col: string, val: unknown) => {
            mocks.buildFilters('in', col, val)
            return chain
          }),
          limit: mocks.buildPoll,
        }
        return { select: () => chain }
      }
      return {
        select: () => ({ eq: mocks.appFilter, maybeSingle: mocks.appLookup }),
      }
    },
  }),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.isNativePlatform(),
  },
}))

vi.mock('~/services/runtimeConfig', () => ({
  getRuntimeConfig: () => ({ appUrl: mocks.runtimeAppUrl }),
}))

vi.mock('~/services/consoleApiHost', () => ({
  CHINA_API_HOST: 'https://api.capgo.cn',
  getConsoleApiHost: () => 'https://api.capgo.app',
  getConsoleWebOrigin: () => mocks.webOrigin,
  isChinaCapgoConsoleHostname: () => false,
}))

vi.mock('~/services/tracking', () => ({
  sendEvent: vi.fn(async () => {}),
}))

vi.mock('~/services/consoleCaptchaFallback', () => ({
  requestConsoleCaptchaFallbackEmail: mocks.requestConsoleCaptchaFallbackEmail,
}))

vi.mock('~/services/onboardingTracking', () => ({
  sendOnboardingEvent: mocks.sendOnboardingEvent,
}))

vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
}))

vi.mock('~/services/userOnboardingWriteQueue', async () => {
  const actual = await vi.importActual<typeof import('~/services/userOnboardingWriteQueue')>('~/services/userOnboardingWriteQueue')
  return {
    serializeUserOnboardingWrite: actual.serializeUserOnboardingWrite,
    replaceUserOnboardingWithRetry: mocks.replaceUserOnboardingWithRetry,
  }
})

vi.mock('~/stores/main', () => ({
  useMainStore: () => mainState,
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => orgState,
  isPendingOrganizationInvite: () => false,
}))

vi.mock('~/utils/onboardingAppCreateHelpers', () => ({
  createOnboardingAppWithFallbackIds: mocks.createOnboardingAppWithFallbackIds,
}))

import OnboardingMobilePathChoice from '../src/components/dashboard/OnboardingMobilePathChoice.vue'

describe('mobileOnboarding helpers', () => {
  it('parses GitHub repository slugs, HTTPS URLs, and SSH URLs', () => {
    expect(parseGithubRepository('acme/my-app')).toEqual({ owner: 'acme', repo: 'my-app', fullName: 'acme/my-app' })
    expect(parseGithubRepository('https://github.com/acme/my-app.git')).toEqual({ owner: 'acme', repo: 'my-app', fullName: 'acme/my-app' })
    expect(parseGithubRepository('git@github.com:acme/my_app.git')).toEqual({ owner: 'acme', repo: 'my_app', fullName: 'acme/my_app' })
    expect(parseGithubRepository('https://github.com/acme/my-app/')).toEqual({ owner: 'acme', repo: 'my-app', fullName: 'acme/my-app' })
    expect(parseGithubRepository('https://github.com/acme/my-app/tree/feature/one')?.fullName).toBe('acme/my-app')
    expect(parseGithubRepository('https://github.com/acme/notes#readme')).toEqual({ owner: 'acme', repo: 'notes', fullName: 'acme/notes' })
    expect(parseGithubRepository('https://github.com/acme/notes?tab=readme-ov-file')).toEqual({ owner: 'acme', repo: 'notes', fullName: 'acme/notes' })
    expect(parseGithubRepository('https://github.com/acme/notes.git?foo=1#top')).toEqual({ owner: 'acme', repo: 'notes', fullName: 'acme/notes' })
    expect(parseGithubRepository('github.com/acme/notes')).toEqual({ owner: 'acme', repo: 'notes', fullName: 'acme/notes' })
    expect(parseGithubRepository('www.github.com/acme/notes#readme')).toEqual({ owner: 'acme', repo: 'notes', fullName: 'acme/notes' })
    expect(parseGithubRepository('github.com/acme/notes/tree/main')).toEqual({ owner: 'acme', repo: 'notes', fullName: 'acme/notes' })
    expect(parseGithubRepository('just-an-app-name')).toBeNull()
    expect(parseGithubRepository('owner/repo/extra')).toBeNull()
    expect(parseGithubRepository('../evil')).toBeNull()
  })

  it('derives display name and reverse-domain app ID from GitHub repo or plain app name', () => {
    expect(deriveAppFromGithubOrName('acme/habit-tracker')).toEqual({
      appName: 'Habit Tracker',
      appId: 'com.acme.habittracker',
      repository: 'acme/habit-tracker',
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('https://github.com/my-org/cool_app')).toEqual({
      appName: 'Cool App',
      appId: 'com.myorg.coolapp',
      repository: 'my-org/cool_app',
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('Pocket Notes', 'Acme Studio')).toEqual({
      appName: 'Pocket Notes',
      appId: 'com.acmestudio.pocketnotes',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('42studio/123')?.appId).toBe('com.app42studio.app123')
    expect(deriveAppFromGithubOrName('123 Notes', '42')?.appId).toBe('com.app42.app123notes')
    expect(deriveAppFromGithubOrName('https://github.com/acme/notes#readme')).toEqual({
      appName: 'Notes',
      appId: 'com.acme.notes',
      repository: 'acme/notes',
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('   ')).toBeNull()
  })

  it('honors a saved completed this_phone choice across reloads', () => {
    expect(shouldShowMobileOnboardingPath({
      onboarding: { mobile_path: 'this_phone', mobile_path_completed_at: '2026-12-13T12:00:00.000Z' },
      explicitResume: false,
      isNewOrganization: false,
      setupScreen: 'choice',
      isPhone: true,
    })).toBe(false)
    expect(shouldShowMobileOnboardingPath({
      onboarding: {},
      explicitResume: false,
      isNewOrganization: false,
      setupScreen: 'choice',
      isPhone: true,
    })).toBe(true)
    expect(shouldShowMobileOnboardingPath({
      onboarding: { mobile_path: 'vibe_coded', mobile_path_app_id: 'com.acme.notes' },
      explicitResume: false,
      isNewOrganization: false,
      setupScreen: 'manual',
      isPhone: false,
    })).toBe(true)
  })

  it('persists and reads mobile onboarding state and keeps mid-flow reloads on /onboarding/app', () => {
    const saved = withMobileOnboardingState({ existing: true }, {
      path: 'vibe_coded',
      orgId: 'org-1',
      appId: 'com.acme.habit',
      appName: 'Habit',
      repository: 'acme/habit',
      completedAt: null,
    })
    expect(readMobileOnboardingState(saved)).toEqual({
      githubSkipped: false,
      path: 'vibe_coded',
      orgId: 'org-1',
      appId: 'com.acme.habit',
      appName: 'Habit',
      repository: 'acme/habit',
      websiteUrl: null,
      completedAt: null,
      mcpConnectedAt: null,
      mcpConnectedOrgId: null,
    })
    expect(shouldKeepMobileVibeOnboardingOnAppPage(saved, '/onboarding/app')).toBe(true)
    expect(shouldKeepMobileVibeOnboardingOnAppPage(saved, '/dashboard')).toBe(false)

    const completed = withMobileOnboardingState(saved, { completedAt: '2026-12-10T15:00:00.000Z' })
    expect(shouldKeepMobileVibeOnboardingOnAppPage(completed, '/onboarding/app')).toBe(false)
  })

  it('builds a tailored cloud-terminal prompt referencing the app and connected repository', () => {
    const connected = buildMobileVibePrompt({
      appId: 'com.acme.habit',
      appName: 'Habit',
      organizationName: 'Acme',
      repository: 'acme/habit',
      branch: 'main',
      githubConnected: true,
    })
    expect(connected).toContain('acme/habit')
    expect(connected).toContain('branch main')
    expect(connected).toContain('com.acme.habit')
    expect(connected).toContain('capgo_start_terminal')
    expect(connected).toContain('capgo_terminal_git_pull')
    expect(connected).toContain('capgo_get_build_install_link')

    const skipped = buildMobileVibePrompt({
      appId: 'com.acme.habit',
      appName: 'Habit',
      githubConnected: false,
    })
    expect(skipped).toContain('com.acme.habit')
    expect(skipped).toContain('capgo_start_terminal')
    expect(skipped).toContain('connect my GitHub repository')

    const withWebUrl = buildMobileVibePrompt({
      appId: 'com.acme.habitpulse',
      appName: 'Habit Pulse',
      websiteUrl: 'https://habit-pulse.lovable.app',
      githubConnected: false,
    })
    expect(withWebUrl).toContain('https://habit-pulse.lovable.app')
    expect(withWebUrl).toContain('Habit Pulse (com.acme.habitpulse)')
  })

  it('parses live web app URLs cleanly without misclassifying GitHub repos or bundle IDs', () => {
    expect(parseGithubRepository('myapp.lovable.app/dashboard')).toBeNull()
    expect(parseWebAppUrl('https://habit-pulse.lovable.app/')).toEqual({
      url: 'https://habit-pulse.lovable.app',
      hostname: 'habit-pulse.lovable.app',
      appName: 'Habit Pulse',
    })
    expect(parseWebAppUrl('https://habit-pulse.lovable.app/preview?token=secret#frag')).toEqual({
      url: 'https://habit-pulse.lovable.app/preview',
      hostname: 'habit-pulse.lovable.app',
      appName: 'Habit Pulse',
    })
    expect(parseWebAppUrl('my-app.vercel.app')).toEqual({
      url: 'https://my-app.vercel.app',
      hostname: 'my-app.vercel.app',
      appName: 'My App',
    })
    expect(parseWebAppUrl('my-app.lovable.app/')).toEqual({
      url: 'https://my-app.lovable.app',
      hostname: 'my-app.lovable.app',
      appName: 'My App',
    })
    expect(parseWebAppUrl('my-app.lovable.app/dashboard')).toEqual({
      url: 'https://my-app.lovable.app/dashboard',
      hostname: 'my-app.lovable.app',
      appName: 'My App',
    })
    expect(parseWebAppUrl('my-app.cloud/preview')).toEqual({
      url: 'https://my-app.cloud/preview',
      hostname: 'my-app.cloud',
      appName: 'My App',
    })
    expect(parseWebAppUrl('mysite.lol/preview?token=secret')).toEqual({
      url: 'https://mysite.lol/preview',
      hostname: 'mysite.lol',
      appName: 'Mysite',
    })
    expect(parseWebAppUrl('myapp.example.com:8443/dashboard')).toEqual({
      url: 'https://myapp.example.com:8443/dashboard',
      hostname: 'myapp.example.com',
      appName: 'Myapp',
    })
    expect(parseWebAppUrl('myapp.example.com/team@work')).toEqual({
      url: 'https://myapp.example.com/team@work',
      hostname: 'myapp.example.com',
      appName: 'Myapp',
    })
    expect(deriveAppIdFromPlainName('Notes/Calendar', 'Acme')).toBe('com.acme.notescalendar')
    expect(isMobileMcpConnectedForOrg({ mobile_mcp_connected_at: '2026-12-14T18:00:00Z', mobile_mcp_connected_org_id: 'org-a' }, 'org-a')).toBe(true)
    expect(isMobileMcpConnectedForOrg({ mobile_mcp_connected_at: '2026-12-14T18:00:00Z', mobile_mcp_connected_org_id: 'org-a' }, 'org-b')).toBe(false)
    expect(parseWebAppUrl('app.acme.com')).toEqual({
      url: 'https://app.acme.com',
      hostname: 'app.acme.com',
      appName: 'Acme',
    })
    expect(parseWebAppUrl('dev.acme.io')).toEqual({
      url: 'https://dev.acme.io',
      hostname: 'dev.acme.io',
      appName: 'Acme',
    })
    expect(parseWebAppUrl('app.myapp.dev')).toEqual({
      url: 'https://app.myapp.dev',
      hostname: 'app.myapp.dev',
      appName: 'Myapp',
    })
    expect(parseWebAppUrl('myapp.run')).toEqual({
      url: 'https://myapp.run',
      hostname: 'myapp.run',
      appName: 'Myapp',
    })
    expect(parseWebAppUrl('myapp.build')).toEqual({
      url: 'https://myapp.build',
      hostname: 'myapp.build',
      appName: 'Myapp',
    })
    expect(parseWebAppUrl('https://app.acme.com')).toEqual({
      url: 'https://app.acme.com',
      hostname: 'app.acme.com',
      appName: 'Acme',
    })
    expect(parseWebAppUrl('https://staging.my-shop.vercel.app')).toEqual({
      url: 'https://staging.my-shop.vercel.app',
      hostname: 'staging.my-shop.vercel.app',
      appName: 'My Shop',
    })
    expect(parseWebAppUrl('https://app.lovable.app')).toEqual({
      url: 'https://app.lovable.app',
      hostname: 'app.lovable.app',
      appName: 'App',
    })
    expect(parseWebAppUrl('https://github.com/acme/habit')).toBeNull()
    expect(parseWebAppUrl('com.acme.habit')).toBeNull()
    expect(parseWebAppUrl('com.acme.app')).toBeNull()
    expect(parseWebAppUrl('nl.acme.app')).toBeNull()
    expect(parseWebAppUrl('ch.acme.app')).toBeNull()
    expect(parseWebAppUrl('dev.acme.app')).toBeNull()
    expect(parseWebAppUrl('app.acme.app')).toBeNull()
    expect(parseWebAppUrl('dev.acme.build')).toBeNull()
    expect(parseWebAppUrl('myapp.com.')).toBeNull()
    expect(parseWebAppUrl('Habit Tracker')).toBeNull()

    expect(deriveAppFromGithubOrName('https://habit-pulse.lovable.app', 'Acme')).toEqual({
      appName: 'Habit Pulse',
      appId: 'com.acme.habitpulse',
      repository: null,
      websiteUrl: 'https://habit-pulse.lovable.app',
    })
    expect(deriveAppFromGithubOrName('my-app.lovable.app/dashboard?token=abc', 'Acme')).toEqual({
      appName: 'My App',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: 'https://my-app.lovable.app/dashboard',
    })
    expect(deriveAppFromGithubOrName('http://localhost:3000/demo?token=secret#frag', 'Acme')).toEqual({
      appName: 'Demo',
      appId: 'com.acme.demo',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('localhost:3000/?token=abc', 'Acme')).toEqual({
      appName: 'My App',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('myhost:3000/?token=abc', 'Acme')).toEqual({
      appName: 'My App',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('[::1]:3000/?token=abc', 'Acme')).toEqual({
      appName: 'My App',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('user:hunter2@myapp.com', 'Acme')).toEqual({
      appName: 'Myapp',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('user:pa/ss@myapp.com', 'Acme')).toEqual({
      appName: 'Myapp',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('user:p@ss@myapp.com', 'Acme')).toEqual({
      appName: 'Myapp',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })
    expect(deriveAppFromGithubOrName('https://user:pass@127.0.0.1/?secret=1', 'Acme')).toEqual({
      appName: 'My App',
      appId: 'com.acme.myapp',
      repository: null,
      websiteUrl: null,
    })

    expect(sanitizeWebsitePreviewName('  "Habit\n\tPulse"`  ')).toBe('Habit Pulse')
    expect(sanitizeWebsitePreviewName('L\'Oréal Studio')).toBe('L\'Oréal Studio')
    expect(sanitizeWebsitePreviewName('A'.repeat(80))).toHaveLength(60)
    // Must not split surrogate pairs (emojis) at the 60 code-point boundary.
    const emojiTitle = `${'A'.repeat(59)}🚀✨`
    const sanitizedEmoji = sanitizeWebsitePreviewName(emojiTitle)
    expect(Array.from(sanitizedEmoji)).toHaveLength(60)
    expect(sanitizedEmoji.endsWith('🚀')).toBe(true)
    expect(() => buildAiChatLaunchUrls(sanitizedEmoji)).not.toThrow()
    expect(() => buildAiChatLaunchUrls('hello \uD83D world')).not.toThrow()
    expect(sanitizeWebsitePreviewName(null)).toBe('')

    const launch = buildAiChatLaunchUrls('Hello Capgo')
    expect(launch.chatgpt).toBe('https://chatgpt.com/?q=Hello%20Capgo')
    expect(launch.claude).toBe('https://claude.ai/new?q=Hello%20Capgo')
    expect(buildDesktopHandoffUrl('https://console.capgo.app/')).toBe('https://console.capgo.app/onboarding/app')
    expect(buildDesktopHandoffUrl('capacitor://localhost')).toBe('https://console.capgo.app/onboarding/app')
    expect(buildDesktopMagicLinkRedirectUrl('https://console.capgo.app/')).toBe('https://console.capgo.app/login?to=%2Fonboarding%2Fapp')
    expect(buildDesktopMagicLinkRedirectUrl('capacitor://localhost')).toBe('https://console.capgo.app/login?to=%2Fonboarding%2Fapp')
  })
})

describe('OnboardingMobilePathChoice component', () => {
  let host: HTMLDivElement | null = null
  let app: ReturnType<typeof createApp> | null = null
  const originalShareDescriptor = Object.getOwnPropertyDescriptor(navigator, 'share')
  const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState')

  function restoreDescriptor(target: object, key: string, descriptor: PropertyDescriptor | undefined) {
    if (descriptor)
      Object.defineProperty(target, key, descriptor)
    else
      delete (target as Record<string, unknown>)[key]
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isNativePlatform.mockReturnValue(false)
    mocks.runtimeAppUrl = 'https://console.capgo.app'
    mocks.webOrigin = 'https://console.capgo.app'
    mocks.getCapgoApiErrorCode.mockReset().mockResolvedValue(null)
    mainState.user.onboarding = {}
    orgState.organizations = []
    orgState.currentOrganization = null
    mocks.appLookup.mockResolvedValue({ data: { app_id: 'com.acme.notes' }, error: null })
    mocks.userOnboardingPoll.mockResolvedValue({ data: { onboarding: {} }, error: null })
    mocks.bundlePoll.mockResolvedValue({ data: [], error: null })
    mocks.bundleMetaPoll.mockResolvedValue({ data: [], error: null })
    mocks.buildPoll.mockResolvedValue({ data: [], error: null })
    mocks.checkPermissions.mockResolvedValue(true)
    mocks.replaceUserOnboardingWithRetry.mockImplementation(async (_uid, current, update) => ({
      status: 'persisted',
      onboarding: update(current),
    }))
    mocks.fetchOrganizations.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    app?.unmount()
    host?.remove()
    app = null
    host = null
    restoreDescriptor(navigator, 'share', originalShareDescriptor)
    restoreDescriptor(navigator, 'clipboard', originalClipboardDescriptor)
    restoreDescriptor(document, 'visibilityState', originalVisibilityDescriptor)
  })

  function mountComponent() {
    host = document.createElement('div')
    document.body.appendChild(host)
    app = createApp(OnboardingMobilePathChoice)
    app.mount(host)
    return host
  }

  function unmountComponent() {
    app?.unmount()
    host?.remove()
    app = null
    host = null
  }

  async function flush() {
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }

  it('retries a failed progress write without provisioning a second app', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true, usedAppId: 'com.acme.notes', app: { app_id: 'com.acme.notes' },
    })
    mocks.invokeCapgoApi.mockResolvedValue({ data: { configured: false }, error: null })
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({ status: 'failed' })
    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')!.click()
    await flush()
    const input = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    input.value = 'acme/notes'
    input.dispatchEvent(new Event('input'))
    const form = container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(container.contains(form)).toBe(true)
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledTimes(1)
    expect(mainState.user.onboarding.mobile_path_app_id).toBe('com.acme.notes')
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).not.toBeNull()
  })

  it('waits for the saved organization after a failed load and retries completion before navigating', async () => {
    mainState.user.onboarding = { mobile_path: 'vibe_coded', mobile_path_org_id: 'org-123', mobile_path_app_id: 'com.acme.notes' }
    mocks.fetchOrganizations.mockRejectedValueOnce(new Error('offline'))
    mocks.invokeCapgoApi.mockResolvedValue({ data: { configured: true, repository: 'acme/notes' }, error: null })
    const container = mountComponent()
    await flush()
    expect(mocks.toastError).toHaveBeenCalled()
    expect(mainState.user.onboarding.mobile_path_app_id).toBe('com.acme.notes')
    expect(mocks.replaceUserOnboardingWithRetry).not.toHaveBeenCalled()
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    await flush()
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()
    const open = container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-open-app"]')!
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({ status: 'failed' })
    open.click()
    await flush()
    expect(mocks.routerPush).not.toHaveBeenCalled()
    open.click()
    await flush()
    expect(mocks.routerPush).toHaveBeenCalledTimes(1)
  })

  it('preserves the saved app on errors and clears it when no longer owned by the workspace', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mainState.user.onboarding = { mobile_path: 'vibe_coded', mobile_path_org_id: 'org-123', mobile_path_app_id: 'com.acme.notes' }
    mocks.appLookup.mockResolvedValueOnce({ error: new Error('offline'), data: null })
      .mockResolvedValueOnce({ error: null, data: null })
    const container = mountComponent()
    await flush()
    expect(mocks.appFilter).toHaveBeenCalledWith('owner_org', 'org-123')
    expect(mocks.appFilter).toHaveBeenCalledWith('app_id', 'com.acme.notes')
    expect(mainState.user.onboarding.mobile_path_app_id).toBe('com.acme.notes')
    const form = container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(mainState.user.onboarding.mobile_path_app_id).toBeNull()
    expect(mocks.invokeCapgoApi).not.toHaveBeenCalled()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).toBeNull()
  })

  it('clears an unavailable workspace only after refresh and lets the user create a replacement', async () => {
    mainState.user.onboarding = {
      mobile_path: 'vibe_coded',
      mobile_path_org_id: 'gone',
      mobile_path_app_id: 'com.acme.old',
      mobile_path_repo: 'acme/old',
      mobile_path_github_skipped: true,
      company: 'Acme',
    }
    mocks.fetchOrganizations.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        orgState.organizations = [{ gid: 'new-org', name: 'Acme' }]
      })
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: { id: 'new-org' }, error: null })
      .mockResolvedValue({ data: { configured: false }, error: null })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true, usedAppId: 'com.acme.notes', app: { app_id: 'com.acme.notes' },
    })
    const container = mountComponent()
    await flush()
    expect(mainState.user.onboarding.mobile_path_org_id).toBe('gone')
    const form = container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(mainState.user.onboarding).toMatchObject({
      mobile_path_org_id: null,
      mobile_path_app_id: null,
      mobile_path_repo: null,
      mobile_path_github_skipped: false,
      company: 'Acme',
    })
    expect(mocks.invokeCapgoApi).not.toHaveBeenCalled()
    const input = form.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    expect(input.value).toBe('')
    input.value = 'acme/notes'
    input.dispatchEvent(new Event('input'))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(mainState.user.onboarding.mobile_path_org_id).toBe('new-org')
    expect(mainState.user.onboarding.mobile_path_app_id).toBe('com.acme.notes')
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).not.toBeNull()
  })

  it('blocks provisioning when permission checks are unavailable', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mocks.checkPermissions.mockRejectedValue(new Error('offline'))
    mainState.user.onboarding = { mobile_path: 'vibe_coded', mobile_path_repo: 'acme/notes' }
    const container = mountComponent()
    await flush()
    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(mocks.fetchOrganizations).toHaveBeenCalled()
    expect(mocks.invokeCapgoApi).not.toHaveBeenCalled()
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()
  })

  it('requires a GitHub token in CodeSyncSettings when the repository differs from the saved one', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mainState.user.onboarding = { mobile_path: 'vibe_coded', mobile_path_org_id: 'org-123', mobile_path_app_id: 'com.acme.notes' }
    mocks.invokeCapgoApi.mockResolvedValue({
      data: {
        configured: true,
        repository: 'acme/notes',
        repository_url: 'https://github.com/acme/notes',
        branch: 'main',
        account_login: 'acme',
      },
      error: null,
    })
    const container = mountComponent()
    await flush()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-coded"] button:last-child.d-btn-ghost')!.click()
    await flush()

    const tokenField = container.querySelector<HTMLInputElement>('[data-test="code-sync"] input[name="token"]')!
    expect(tokenField.required).toBe(false)

    const repoField = container.querySelector<HTMLInputElement>('[data-test="code-sync"] input[name="repository"]')!
    for (const equivalent of ['https://github.com/acme/notes.git', 'git@github.com:acme/notes.git', ' acme/notes/ ']) {
      repoField.value = equivalent
      repoField.dispatchEvent(new Event('input'))
      await flush()
      expect(tokenField.required).toBe(false)
    }

    repoField.value = 'acme/other'
    repoField.dispatchEvent(new Event('input'))
    await flush()
    expect(tokenField.required).toBe(true)

    repoField.value = 'acme/notes'
    repoField.dispatchEvent(new Event('input'))
    await flush()
    expect(tokenField.required).toBe(false)
  })

  it('blocks navigation during removal and clears the connection even if refresh fails', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mainState.user.onboarding = { mobile_path: 'vibe_coded', mobile_path_org_id: 'org-123', mobile_path_app_id: 'com.acme.notes' }
    mocks.invokeCapgoApi.mockResolvedValue({ data: { configured: true, repository: 'acme/notes' }, error: null })
    const container = mountComponent()
    await flush()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-coded"] button:last-child.d-btn-ghost')!.click()
    await flush()
    let finish!: () => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ error: null })
    })).mockResolvedValueOnce({ error: new Error('offline') })
    container.querySelector<HTMLButtonElement>('[data-test="code-sync"] button[type="button"]')!.click()
    await nextTick()
    const skip = container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-skip-github"]')!
    expect(skip.disabled).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-github-next"]')?.disabled).toBe(true)
    finish()
    await flush()
    expect(skip.disabled).toBe(false)
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github-next"]')).toBeNull()
    expect(container.querySelector('[data-test="code-sync-status"]')).toBeNull()
    expect(container.querySelector('output')?.textContent).toContain('code-sync-load-failed')
  })

  it('retries a failed refresh on user retry and auto-recovers from a stale workspace refresh before creating the app', async () => {
    vi.useFakeTimers()
    orgState.organizations = [{ gid: 'readonly', name: 'Existing' }]
    mocks.checkPermissions.mockResolvedValue(false)
    mainState.user.onboarding = { mobile_path: 'vibe_coded', mobile_path_repo: 'acme/notes' }
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: { id: 'new-org' }, error: null })
      .mockResolvedValue({ data: { configured: false }, error: null })
    mocks.fetchOrganizations.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        orgState.organizations.push({ gid: 'new-org', name: 'Acme' })
      })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true, usedAppId: 'com.acme.notes', app: { app_id: 'com.acme.notes' },
    })
    const container = mountComponent()
    await vi.advanceTimersByTimeAsync(0)
    const form = container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!

    // Attempt 1 fails immediately on network error without repeating POST on retry.
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()

    // Attempt 2 receives a stale list, auto-retries after 250ms, and succeeds without a third submit.
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.advanceTimersByTimeAsync(300)

    expect(mocks.invokeCapgoApi.mock.calls.filter(([path]) => path === 'organization')).toHaveLength(1)
    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledTimes(1)
    expect(orgState.upsertOrganizationApp).toHaveBeenCalledWith(expect.objectContaining({ owner_org: 'new-org', app_id: 'com.acme.notes' }))
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).not.toBeNull()
  })

  it('provisions org and app, connects GitHub code sync, and shows tailored MCP prompt', async () => {
    mocks.fetchOrganizations.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    })
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST')
        return { data: { id: 'org-123' }, error: null }
      if (path.startsWith('build/code-sync?app_id=') && opts?.method === 'GET')
        return { data: { configured: false, repository: null, repository_url: null, branch: null, account_login: null }, error: null }
      if (path === 'build/code-sync/session' && opts?.method === 'PUT')
        return { data: { configured: true, repository: 'acme/pocket-app', repository_url: 'https://github.com/acme/pocket-app', branch: 'main', account_login: 'acme' }, error: null }
      return { data: null, error: null }
    })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      app: { app_id: 'com.acme.pocketapp' },
      usedAppId: 'com.acme.pocketapp',
      originalAppId: 'com.acme.pocketapp',
      wasRetried: false,
    })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    expect(container.querySelector('[data-test="onboarding-mobile-vibe-workspace"]')).not.toBeNull()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'acme/pocket-app'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('organization', expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({
        intent: 'builder',
        developmentEnvironment: 'hosted_builder',
        startingOut: true,
      }),
    }))
    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ownerOrgId: 'org-123',
        baseAppId: 'com.acme.pocketapp',
        appName: 'Pocket App',
      }),
      expect.anything(),
    )

    // Step 2: embedded CodeSyncSettings
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).not.toBeNull()
    expect(orgState.upsertOrganizationApp).toHaveBeenCalledWith(expect.objectContaining({ app_id: 'com.acme.pocketapp', owner_org: 'org-123' }))
    expect(container.querySelector<HTMLInputElement>('input[name="repository"]')?.value).toBe('acme/pocket-app')
    const tokenInput = container.querySelector<HTMLInputElement>('input[name="token"]')!
    tokenInput.value = 'github_pat_test123'
    container.querySelector<HTMLFormElement>('[data-test="code-sync"] form')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await nextTick()
    expect(container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-skip-github"]')?.disabled).toBe(true)
    await flush()

    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('build/code-sync/session', expect.objectContaining({
      method: 'PUT',
      body: expect.objectContaining({ repository: 'acme/pocket-app' }),
    }))

    // Step 3: MCP step with tailored prompt referencing app_id and repo
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-coded"]')).not.toBeNull()
    const promptText = container.querySelector('[data-test="onboarding-mobile-vibe-prompt-text"]')?.textContent ?? ''
    expect(promptText).toContain('acme/pocket-app')
    expect(promptText).toContain('com.acme.pocketapp')
    expect(promptText).toContain('capgo_start_terminal')
  })

  it('restores the build step with the supplied repository after skipping GitHub', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mainState.user.onboarding = withMobileOnboardingState({}, {
      path: 'vibe_coded',
      orgId: 'org-123',
      appId: 'com.acme.pocketapp',
      appName: 'Pocket App',
      repository: 'acme/pocket-app',
      completedAt: null,
    }) as Record<string, unknown>

    mocks.invokeCapgoApi.mockResolvedValue({
      data: { configured: false, repository: null, repository_url: null, branch: null, account_login: null },
      error: null,
    })

    const container = mountComponent()
    await flush()

    // Reloaded right on Step 2 (GitHub)
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).not.toBeNull()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-skip-github"]')?.click()
    await flush()

    expect(container.querySelector('[data-test="onboarding-mobile-vibe-coded"]')).not.toBeNull()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-connect-github-pill"]')).not.toBeNull()
    app?.unmount()
    container.remove()
    const reloaded = mountComponent()
    await flush()
    expect(reloaded.querySelector('[data-test="onboarding-mobile-vibe-prompt-text"]')?.textContent).toContain('connect my GitHub repository acme/pocket-app')
    expect(mocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_mobile_vibe_github_skipped', {
      org_id: 'org-123',
      app_id: 'com.acme.pocketapp',
    })
  })

  it('does not reuse an existing org without org.create_app and reports failures via toast', async () => {
    orgState.organizations = [{ gid: 'org-member-only', name: 'Readonly Team' }]
    mocks.checkPermissions.mockResolvedValue(false)
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST')
        return { data: null, error: new Error('boom') }
      return { data: null, error: null }
    })

    const container = mountComponent()
    await flush()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    // Workspace summary stays visible because the existing org lacks org.create_app, and Edit opens the input.
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-summary"]')).not.toBeNull()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-edit-org"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-input"]')).not.toBeNull()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'acme/pocket-app'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    expect(mocks.checkPermissions).toHaveBeenCalledWith('org.create_app', { orgId: 'org-member-only' }, { throwOnError: true })
    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('organization', expect.objectContaining({ method: 'POST' }))
    expect(mocks.toastError).toHaveBeenCalledWith('cannot-create-org')
  })

  it('uses the reused organization name when deriving the app ID for a plain app name', async () => {
    orgState.organizations = [{ gid: 'org-existing', name: 'Acme Studio' }]
    mocks.checkPermissions.mockResolvedValue(true)
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      usedAppId: 'com.acmestudio.notes',
      app: { name: 'Notes', icon_url: null, need_onboarding: true, onboarding: null },
    })
    mocks.invokeCapgoApi.mockResolvedValue({
      data: { configured: false, repository: null, repository_url: null, branch: null, account_login: null },
      error: null,
    })

    const container = mountComponent()
    await flush()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    // Existing org is reused so neither workspace summary nor input is shown.
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-summary"]')).toBeNull()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-input"]')).toBeNull()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ownerOrgId: 'org-existing',
        baseAppId: 'com.acmestudio.notes',
        orgName: 'Acme Studio',
      }),
      expect.anything(),
    )
    // Plain app name without a GitHub repo skips Step 2 and opens Step 3 directly.
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-coded"]')).not.toBeNull()
    expect(mainState.user.onboarding.mobile_path_github_skipped).toBe(true)
    // Tapping the amber pill still opens Step 2 cleanly.
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-connect-github-pill"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-github"]')).not.toBeNull()
  })

  it('keeps a user-edited repository in CodeSyncSettings after a failed save so retry submits the edited repo', async () => {
    mainState.user.onboarding = {
      mobile_path: 'vibe_coded',
      mobile_path_org_id: 'org-123',
      mobile_path_app_id: 'com.acme.wrong',
      mobile_path_repo: 'acme/wrong',
    }
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mocks.appLookup.mockResolvedValue({
      data: { app_id: 'com.acme.wrong', owner_org: 'org-123', name: 'Wrong' },
      error: null,
    })
    let putAttempts = 0
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string, body?: Record<string, unknown> }) => {
      if (path.startsWith('build/code-sync?'))
        return { data: { configured: false, repository: null, repository_url: null, branch: null, account_login: null }, error: null }
      if (path === 'build/code-sync/session' && opts?.method === 'PUT') {
        putAttempts += 1
        if (putAttempts === 1)
          return { data: null, error: new Error('bad token') }
        return {
          data: {
            configured: true,
            repository: opts.body?.repository,
            repository_url: `https://github.com/${opts.body?.repository}`,
            branch: 'main',
            account_login: 'acme',
          },
          error: null,
        }
      }
      return { data: null, error: null }
    })

    const container = mountComponent()
    await flush()

    const repoField = container.querySelector<HTMLInputElement>('[data-test="code-sync"] input[name="repository"]')!
    const tokenField = container.querySelector<HTMLInputElement>('[data-test="code-sync"] input[name="token"]')!
    const form = container.querySelector<HTMLFormElement>('[data-test="code-sync"] form')!

    expect(repoField.value).toBe('acme/wrong')
    repoField.value = 'acme/right'
    repoField.dispatchEvent(new Event('input'))
    tokenField.value = 'bad-token-value-1234567890'
    tokenField.dispatchEvent(new Event('input'))
    await flush()

    const branch = container.querySelector<HTMLInputElement>('[data-test="code-sync"] input[name="branch"]')!
    branch.value = 'my branch'
    branch.dispatchEvent(new Event('input'))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    expect(putAttempts).toBe(0)
    expect(branch.getAttribute('aria-invalid')).toBe('true')
    container.querySelector<HTMLButtonElement>('[data-test="code-sync-reset-branch"]')!.click()
    await flush()
    expect(branch.value).toBe('main')
    expect(branch.getAttribute('aria-invalid')).toBe('false')
    expect(tokenField.value).toBe('bad-token-value-1234567890')
    expect(repoField.value).toBe('acme/right')

    // First submit fails — edited repository must NOT revert to acme/wrong.
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    expect(repoField.value).toBe('acme/right')

    // Retry with fixed token submits acme/right.
    tokenField.value = 'good-token-value-1234567890'
    tokenField.dispatchEvent(new Event('input'))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith(
      'build/code-sync/session',
      expect.objectContaining({
        method: 'PUT',
        body: expect.objectContaining({ repository: 'acme/right' }),
      }),
    )
  })

  it('keeps the phone chooser open and shows retry feedback when saving this_phone fails', async () => {
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({
      status: 'error',
      error: new Error('network error'),
    })
    const onContinueHere = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    app = createApp(OnboardingMobilePathChoice, { onContinueHere })
    app.mount(container)
    await flush()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-this-phone"]')?.click()
    await flush()

    expect(onContinueHere).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('something-went-wrong-try-again-later')
    expect(container.querySelector('[data-test="onboarding-mobile-path-this-phone"]')).not.toBeNull()

    // Retry succeeds and emits continueHere.
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({
      status: 'persisted',
      onboarding: { mobile_path: 'this_phone', mobile_path_completed_at: '2026-12-13T16:00:00.000Z' },
    })
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-this-phone"]')?.click()
    await flush()

    expect(onContinueHere).toHaveBeenCalledTimes(1)
  })

  it('preserves this_phone completion when a pending deleted-app lookup finishes afterward', async () => {
    mainState.user.onboarding = {
      mobile_path: 'vibe_coded',
      mobile_path_org_id: 'org-123',
      mobile_path_app_id: 'com.acme.deleted',
      mobile_path_repo: 'acme/deleted',
    }
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]

    let resolveLookup!: (value: { data: null, error: null }) => void
    mocks.appLookup.mockImplementationOnce(() => new Promise((resolve) => {
      resolveLookup = resolve
    }))

    let resolvePhoneWrite!: (value: { status: 'persisted', onboarding: Record<string, unknown> }) => void
    let cleanupStarted = false
    const writes: Array<(current: Record<string, unknown>) => Record<string, unknown>> = []
    mocks.replaceUserOnboardingWithRetry
      .mockImplementationOnce(async (_uid: string, current: Record<string, unknown>, updater: (c: Record<string, unknown>) => Record<string, unknown>) => ({
        status: 'persisted',
        onboarding: updater(current),
      }))
      .mockImplementationOnce(async (_uid: string, current: Record<string, unknown>, updater: (c: Record<string, unknown>) => Record<string, unknown>) => {
        writes.push(updater)
        return new Promise((resolve) => {
          resolvePhoneWrite = resolve
        })
      })
      .mockImplementationOnce(async (_uid: string, current: Record<string, unknown>, updater: (c: Record<string, unknown>) => Record<string, unknown>) => {
        cleanupStarted = true
        const next = updater(current)
        return { status: 'persisted', onboarding: next }
      })

    const onContinueHere = vi.fn()
    const container = document.createElement('div')
    document.body.appendChild(container)
    app = createApp(OnboardingMobilePathChoice, { onContinueHere })
    app.mount(container)
    await flush()

    // Tap Back while the deleted-app lookup is still pending.
    const backButton = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-workspace"] button[type="button"]'))
      .find(button => button.textContent?.includes('button-back'))
    backButton?.click()
    await flush()

    // Tap "Continue on this phone anyway".
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-this-phone"]')?.click()
    await flush()

    // Deleted-app lookup resolves while the phone write is in flight; real queue holds cleanup.
    resolveLookup({ data: null, error: null })
    await flush()
    expect(cleanupStarted).toBe(false)

    // Phone write finishes with this_phone + completedAt, then queued cleanup runs against it.
    const savedPhoneState = writes[0]!(mainState.user.onboarding)
    resolvePhoneWrite({ status: 'persisted', onboarding: savedPhoneState })
    await flush()
    await flush()

    expect(cleanupStarted).toBe(true)
    expect(onContinueHere).toHaveBeenCalledTimes(1)
    expect(readMobileOnboardingState(mainState.user.onboarding).path).toBe('this_phone')
    expect(readMobileOnboardingState(mainState.user.onboarding).completedAt).not.toBeNull()
    expect(readMobileOnboardingState(mainState.user.onboarding).appId).toBeNull()
  })

  it('clears stale app fields and completedAt when a previously completed vibe_coded app was deleted', async () => {
    mainState.user.onboarding = {
      mobile_path: 'vibe_coded',
      mobile_path_org_id: 'org-123',
      mobile_path_app_id: 'com.acme.deleted',
      mobile_path_repo: 'acme/deleted',
      mobile_path_github_skipped: true,
      mobile_path_completed_at: '2026-12-13T10:00:00.000Z',
    }
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mocks.appLookup.mockResolvedValueOnce({ data: null, error: null })
    mocks.checkPermissions.mockResolvedValue(true)

    const container = mountComponent()
    await flush()
    await flush()

    const state = readMobileOnboardingState(mainState.user.onboarding)
    expect(state.appId).toBeNull()
    expect(state.orgId).toBeNull()
    expect(state.githubSkipped).toBe(false)
    expect(state.completedAt).toBeNull()
    // User can pick AI app builder cleanly without stale app state.
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-workspace"]')).not.toBeNull()
  })

  it('auto-disambiguates a 23505 conflict on the untouched default workspace name without mutating the previewed app ID', async () => {
    mocks.getCapgoApiErrorCode.mockResolvedValueOnce('23505')
    let orgPostCount = 0
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string, body?: { name?: string } }) => {
      if (path === 'organization' && opts?.method === 'POST') {
        orgPostCount += 1
        if (orgPostCount === 1)
          return { data: null, error: new Error('duplicate') }
        return { data: { id: 'org-disambiguated' }, error: null }
      }
      return { data: { configured: false }, error: null }
    })
    mocks.fetchOrganizations
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        orgState.organizations = [{ gid: 'org-disambiguated', name: 'Unique Workspace' }]
      })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      usedAppId: 'com.aionboardingdefaultorgname.notes',
      app: { app_id: 'com.aionboardingdefaultorgname.notes', name: 'Notes' },
    })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    const previewedAppId = container.querySelector('code')?.textContent?.trim()
    expect(previewedAppId).toBeTruthy()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    const orgPosts = mocks.invokeCapgoApi.mock.calls.filter(([path, opts]) => path === 'organization' && opts?.method === 'POST')
    expect(orgPosts).toHaveLength(2)
    expect(orgPosts[1]?.[1]?.body?.name).toMatch(/^.+ [0-9a-f]{4}$/)
    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        ownerOrgId: 'org-disambiguated',
        baseAppId: previewedAppId,
      }),
      expect.anything(),
    )
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-coded"]')).not.toBeNull()
  })

  it('reuses an existing eligible organization revealed by refresh on 23505 instead of creating a duplicate', async () => {
    mocks.getCapgoApiErrorCode.mockResolvedValueOnce('23505')
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST')
        return { data: null, error: new Error('duplicate') }
      return { data: { configured: false }, error: null }
    })
    mocks.fetchOrganizations
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        orgState.organizations = [{ gid: 'org-recovered', name: 'Existing Default' }]
      })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      usedAppId: 'com.acme.notes',
      app: { app_id: 'com.acme.notes', name: 'Notes' },
    })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    const orgPosts = mocks.invokeCapgoApi.mock.calls.filter(([path, opts]) => path === 'organization' && opts?.method === 'POST')
    expect(orgPosts).toHaveLength(1)
    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ownerOrgId: 'org-recovered' }),
      expect.anything(),
    )
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-coded"]')).not.toBeNull()
  })

  it('does not create a suffixed duplicate org when refresh fails after a 23505 conflict', async () => {
    mocks.getCapgoApiErrorCode.mockResolvedValueOnce('23505')
    mocks.invokeCapgoApi.mockResolvedValue({ data: null, error: new Error('duplicate') })
    mocks.fetchOrganizations
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('offline'))

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    const orgPosts = mocks.invokeCapgoApi.mock.calls.filter(([path, opts]) => path === 'organization' && opts?.method === 'POST')
    expect(orgPosts).toHaveLength(1)
    expect(mocks.toastError).toHaveBeenCalledWith('something-went-wrong-try-again-later')
  })

  it('keeps the workspace input mounted while typing past 3 characters from a short saved org_name', async () => {
    mainState.user.onboarding = { org_name: 'Ab' }
    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const orgInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-org-input"]')!
    expect(orgInput).not.toBeNull()
    orgInput.value = 'Abc'
    orgInput.dispatchEvent(new Event('input'))
    await flush()

    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-input"]')).not.toBeNull()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-summary"]')).toBeNull()
  })

  it('loads code-sync status when restoring directly onto Step 3 after skipping GitHub', async () => {
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mainState.user.onboarding = withMobileOnboardingState({}, {
      path: 'vibe_coded',
      orgId: 'org-123',
      appId: 'com.acme.notes',
      appName: 'Notes',
      repository: null,
      githubSkipped: true,
      completedAt: null,
    }) as Record<string, unknown>
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'build/code-sync?app_id=com.acme.notes' && opts?.method === 'GET') {
        return {
          data: {
            configured: true,
            repository: 'acme/connected-app',
            repository_url: 'https://github.com/acme/connected-app',
            branch: 'release',
            account_login: 'acme',
          },
          error: null,
        }
      }
      return { data: null, error: null }
    })

    const container = mountComponent()
    await flush()
    await flush()

    expect(container.querySelector('[data-test="onboarding-mobile-vibe-coded"]')).not.toBeNull()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-connect-github-pill"]')).toBeNull()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-ready-summary"]')?.textContent).toContain('acme/connected-app')
    const prompt = container.querySelector('[data-test="onboarding-mobile-vibe-prompt-text"]')?.textContent ?? ''
    expect(prompt).toContain('acme/connected-app (branch release)')
  })

  it('shows inline workspace validation errors for short names and custom 23505 conflicts', async () => {
    mocks.getCapgoApiErrorCode.mockResolvedValue('23505')
    mocks.invokeCapgoApi.mockResolvedValue({ data: null, error: new Error('duplicate') })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-vibe-edit-org"]')?.click()
    await flush()
    const orgInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-org-input"]')!
    orgInput.value = 'Ab'
    orgInput.dispatchEvent(new Event('input'))
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-error"]')?.textContent).toContain('onboarding-company-name-min-length')

    orgInput.value = 'Taken Workspace'
    orgInput.dispatchEvent(new Event('input'))
    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'My App'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()

    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-error"]')?.textContent).toContain('org-with-this-name-exists')
    expect(mocks.toastError).toHaveBeenCalledWith('org-with-this-name-exists')

    // Editing the workspace name clears the conflict error immediately and updates the created app ID on retry.
    mocks.getCapgoApiErrorCode.mockResolvedValue(null)
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST')
        return { data: { id: 'org-fresh' }, error: null }
      return { data: { configured: false }, error: null }
    })
    mocks.fetchOrganizations.mockImplementation(async () => {
      orgState.organizations = [{ gid: 'org-fresh', name: 'Fresh Workspace' }]
    })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      usedAppId: 'com.freshworkspace.myapp',
      app: { app_id: 'com.freshworkspace.myapp', name: 'My App' },
    })
    orgInput.value = 'Fresh Workspace'
    orgInput.dispatchEvent(new Event('input'))
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-org-error"]')).toBeNull()
    expect(container.querySelector('code')?.textContent?.trim()).toBe('com.freshworkspace.myapp')

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()
    await flush()
    expect(mocks.createOnboardingAppWithFallbackIds).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ baseAppId: 'com.freshworkspace.myapp' }),
      expect.anything(),
    )
  })

  it('lets a user switch directly from desktop handoff confirmation to the phone AI setup', async () => {
    mocks.requestConsoleCaptchaFallbackEmail.mockResolvedValue({ error: null })
    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-desktop"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-desktop-sent"]')).not.toBeNull()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-switch-vibe"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-workspace"]')).not.toBeNull()
    expect(mocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_mobile_path_selected', { path: 'vibe_coded' })
  })

  it('aborts default-name 23505 recovery without creating a suffixed organization after unmount', async () => {
    mocks.getCapgoApiErrorCode.mockResolvedValueOnce('23505')
    let orgPostCount = 0
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST') {
        orgPostCount += 1
        return { data: null, error: new Error('duplicate') }
      }
      return { data: { configured: false }, error: null }
    })

    let resolveRecoveryFetch!: () => void
    mocks.fetchOrganizations
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveRecoveryFetch = resolve
      }))

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()

    expect(orgPostCount).toBe(1)
    unmountComponent()
    resolveRecoveryFetch()
    await flush()
    await flush()

    expect(orgPostCount).toBe(1)
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('aborts organization provisioning if unmounted during initial refresh or permission lookup', async () => {
    let resolveInitialRefresh!: () => void
    mocks.fetchOrganizations.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveInitialRefresh = resolve
    }))

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()

    unmountComponent()
    resolveInitialRefresh()
    await flush()
    await flush()

    expect(mocks.invokeCapgoApi).not.toHaveBeenCalledWith('organization', expect.anything())
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()

    // Also verify unmount while checking permissions on an existing organization before org/app creation.
    orgState.organizations = [{ gid: 'org-1', name: 'Acme' }]
    const secondContainer = mountComponent()
    await flush()
    secondContainer.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const secondRepoInput = secondContainer.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    secondRepoInput.value = 'Notes'
    secondRepoInput.dispatchEvent(new Event('input'))
    await flush()

    let resolvePermCheck: ((allowed: boolean) => void) | undefined
    mocks.checkPermissions.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolvePermCheck = resolve
    }))
    mocks.setCurrentOrganization.mockClear()

    secondContainer.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()

    expect(resolvePermCheck).toBeTypeOf('function')
    unmountComponent()
    resolvePermCheck!(true)
    await flush()
    await flush()

    expect(mocks.setCurrentOrganization).not.toHaveBeenCalled()
    expect(mocks.invokeCapgoApi).not.toHaveBeenCalledWith('organization', expect.anything())
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()
  })

  it('aborts after unmount during recovery permission check and created-organization refresh', async () => {
    // 1. Unmount while recovery findEligibleOrganization() is awaiting permissions.
    mocks.getCapgoApiErrorCode.mockResolvedValueOnce('23505')
    let orgPostCount = 0
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST') {
        orgPostCount += 1
        return { data: null, error: new Error('duplicate') }
      }
      return { data: { configured: false }, error: null }
    })
    let resolveRecoveryPerm!: (allowed: boolean) => void
    mocks.fetchOrganizations
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(async () => {
        orgState.organizations = [{ gid: 'org-existing', name: 'Existing' }]
      })
    mocks.checkPermissions.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
      resolveRecoveryPerm = resolve
    }))

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()

    expect(orgPostCount).toBe(1)
    unmountComponent()
    resolveRecoveryPerm(false)
    await flush()
    await flush()

    expect(orgPostCount).toBe(1)
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()

    // 2. Unmount while loadCreatedOrganization() is awaiting fetchOrganizations().
    orgState.organizations = []
    let resolveCreatedRefresh: (() => void) | undefined
    mocks.invokeCapgoApi.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === 'organization' && opts?.method === 'POST')
        return { data: { id: 'org-created' }, error: null }
      return { data: { configured: false }, error: null }
    })
    mocks.fetchOrganizations
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveCreatedRefresh = () => {
          orgState.organizations = [{ gid: 'org-created', name: 'Created' }]
          resolve()
        }
      }))

    const secondContainer = mountComponent()
    secondContainer.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const secondRepoInput = secondContainer.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    secondRepoInput.value = 'Notes'
    secondRepoInput.dispatchEvent(new Event('input'))
    await flush()

    mocks.setCurrentOrganization.mockClear()
    secondContainer.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()

    expect(resolveCreatedRefresh).toBeTypeOf('function')
    unmountComponent()
    resolveCreatedRefresh!()
    await flush()
    await flush()

    expect(mocks.setCurrentOrganization).not.toHaveBeenCalled()
    expect(mocks.createOnboardingAppWithFallbackIds).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('omits the About you step from the header stepper when phones skip /onboarding/name', async () => {
    mainState.user = {
      ...mainState.user,
      onboarding: {},
    }
    const container = mountComponent()
    await flush()

    // Single-step choice screen hides the redundant progress nav.
    expect(container.querySelector('nav[aria-label="app-onboarding-progress-label"]')).toBeNull()

    // Vibe-coded flow starts at Step 1 (App) with 3 steps instead of a completed About you step.
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()
    const vibeSteps = container.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')
    expect(vibeSteps).toHaveLength(3)
    expect(vibeSteps[0].textContent).toContain('onboarding-mobile-vibe-step-tab-app')
    unmountComponent()

    // Users who already completed About you still see the About you step.
    mainState.user = {
      ...mainState.user,
      onboarding: { profile_completed_at: '2026-12-14T12:00:00Z' },
    }
    const completedContainer = mountComponent()
    await flush()
    const completedSteps = completedContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')
    expect(completedSteps).toHaveLength(2)
    expect(completedSteps[0].textContent).toContain('unified-onboarding-step-about-you')
  })

  it('persists profile_skipped_name_gate before creating an org in vibe_coded flow and blocks org creation on marker write failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    mainState.user = {
      ...mainState.user,
      first_name: '',
      onboarding: {},
    }
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({ status: 'error' })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await flush()

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'Notes'
    repoInput.dispatchEvent(new Event('input'))
    await flush()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await flush()

    expect(mocks.invokeCapgoApi).not.toHaveBeenCalledWith('organization', expect.anything())
    expect(mocks.toastError).toHaveBeenCalled()
  })

  it('passes /login?to=%2Fonboarding%2Fapp magic-link redirect and keeps native share and link copy available even if email fails', async () => {
    mocks.requestConsoleCaptchaFallbackEmail.mockResolvedValueOnce({ error: new Error('rate_limited') })
    const shareMock = vi.fn(async () => {})
    const writeTextMock = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: writeTextMock } })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-desktop"]')?.click()
    await flush()

    expect(mocks.requestConsoleCaptchaFallbackEmail).toHaveBeenCalledWith(
      'dev@example.com',
      'magic_link',
      expect.stringMatching(/\/login\?to=%2Fonboarding%2Fapp$/),
    )
    // Handoff screen opens with Share, Copy, and Retry even when the email request fails.
    expect(container.querySelector('[data-test="onboarding-mobile-desktop-sent"]')).not.toBeNull()
    expect(container.querySelector('[data-test="onboarding-mobile-desktop-email-failed"]')).not.toBeNull()

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-share"]')?.click()
    await flush()
    expect(shareMock).toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringMatching(/\/onboarding\/app$/),
    }))
    expect(mocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_desktop_handoff_shared', {
      method: 'web_share',
      outcome: 'shared',
    })

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-copy-link"]')?.click()
    await flush()
    expect(writeTextMock).toHaveBeenCalledWith(expect.stringMatching(/\/onboarding\/app$/))
    expect(mocks.sendOnboardingEvent).toHaveBeenCalledWith('onboarding_desktop_handoff_shared', {
      method: 'clipboard',
      outcome: 'copied',
    })

    // Retrying email updates confirmation state on success, and a subsequent failed resend preserves the sent state.
    mocks.requestConsoleCaptchaFallbackEmail.mockResolvedValueOnce({ error: null })
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-resend"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-desktop-email-failed"]')).toBeNull()

    mocks.requestConsoleCaptchaFallbackEmail.mockResolvedValueOnce({ error: new Error('rate_limited') })
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-resend"]')?.click()
    await flush()
    expect(container.querySelector('[data-test="onboarding-mobile-desktop-email-failed"]')).toBeNull()
  })

  it('uses the configured public console origin for desktop handoff links inside native Capacitor apps', async () => {
    mocks.isNativePlatform.mockReturnValue(true)
    mocks.webOrigin = 'capacitor://localhost'
    mocks.runtimeAppUrl = 'https://console.capgo.app/'
    mocks.requestConsoleCaptchaFallbackEmail.mockResolvedValueOnce({ error: null })
    const shareMock = vi.fn(async () => {})
    const writeTextMock = vi.fn(async () => {})
    Object.defineProperty(navigator, 'share', { configurable: true, value: shareMock })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: writeTextMock } })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-desktop"]')?.click()
    await flush()

    expect(mocks.requestConsoleCaptchaFallbackEmail).toHaveBeenCalledWith(
      'dev@example.com',
      'magic_link',
      'https://console.capgo.app/login?to=%2Fonboarding%2Fapp',
    )

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-share"]')?.click()
    await flush()
    expect(shareMock).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://console.capgo.app/onboarding/app',
    }))

    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-desktop-copy-link"]')?.click()
    await flush()
    expect(writeTextMock).toHaveBeenCalledWith('https://console.capgo.app/onboarding/app')
  })

  it('detects live web URLs via website_preview (deriving plain IDs), survives reload, reuses compact McpConnectCard, and polls org-scoped MCP + published releases live', async () => {
    vi.useFakeTimers()
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mocks.invokeCapgoApi.mockImplementation(async (path: string) => {
      if (path === 'private/website_preview')
        return { data: { name: '  "Notes/Calendar"  ' }, error: null }
      return { data: { configured: false }, error: null }
    })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      usedAppId: 'com.acme.notescalendar',
      app: { app_id: 'com.acme.notescalendar', name: 'Notes/Calendar' },
    })
    mocks.appLookup.mockResolvedValue({ data: { app_id: 'com.acme.notescalendar' }, error: null })
    mocks.userOnboardingPoll.mockResolvedValue({
      data: {
        onboarding: {
          mobile_mcp_connected_at: '2026-12-14T17:00:00.000Z',
          mobile_mcp_connected_org_id: 'org-123',
        },
      },
      error: null,
    })
    mocks.bundlePoll.mockResolvedValue({
      data: [{ id: 1 }],
      error: null,
    })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await nextTick()
    await vi.advanceTimersByTimeAsync(10)

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'https://habit-pulse.lovable.app/preview?token=secret#hash'
    repoInput.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(500)
    await nextTick()

    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('private/website_preview', {
      body: { website: 'https://habit-pulse.lovable.app/preview' },
    })
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-website-detected"]')?.textContent).toContain('onboarding-mobile-vibe-website-detected')
    // Preview title "Notes/Calendar" must NOT be parsed as a GitHub owner/repo slug.
    expect(container.querySelector('code')?.textContent?.trim()).toBe('com.acme.notescalendar')

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()

    expect(container.querySelector('[data-test="mcp-connect-card"]')).not.toBeNull()
    expect(container.querySelector('[data-test="mcp-connect-copy-url"] code')?.textContent).toBe('https://api.capgo.app/mcp')
    const chatgptLink = container.querySelector<HTMLAnchorElement>('[data-test="onboarding-mobile-vibe-open-chatgpt"]')
    const claudeLink = container.querySelector<HTMLAnchorElement>('[data-test="onboarding-mobile-vibe-open-claude"]')
    expect(chatgptLink?.href).toContain('https://chatgpt.com/?q=')
    expect(claudeLink?.href).toContain('https://claude.ai/new?q=')
    expect(decodeURIComponent(chatgptLink?.href ?? '')).toContain('https://habit-pulse.lovable.app/preview')
    expect(decodeURIComponent(chatgptLink?.href ?? '')).not.toContain('token=secret')

    expect(mocks.bundleFilters).toHaveBeenCalledWith('eq', 'deleted', false)
    expect(mocks.bundleFilters).toHaveBeenCalledWith('neq', 'storage_provider', 'revert_to_builtin')
    expect(mocks.bundleFilters).toHaveBeenCalledWith('neq', 'name', 'builtin')
    expect(mocks.bundleFilters).toHaveBeenCalledWith('neq', 'name', 'unknown')
    expect(mocks.bundleFilters).toHaveBeenCalledWith('gt', 'manifest_count', 0)
    expect(mocks.buildFilters).toHaveBeenCalledWith('in', 'status', ['succeeded', 'released'])

    expect(container.querySelector('[data-test="onboarding-mobile-vibe-status-mcp"]')?.textContent).toContain('onboarding-mobile-vibe-status-mcp-connected')
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-status-release"]')?.textContent).toContain('onboarding-mobile-vibe-status-release-ready')
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-open-app-detected"]')).not.toBeNull()

    // Remount from persisted onboarding state to confirm websiteUrl survives reload.
    unmountComponent()
    const reloaded = mountComponent()
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()
    const reloadedChatgpt = reloaded.querySelector<HTMLAnchorElement>('[data-test="onboarding-mobile-vibe-open-chatgpt"]')
    expect(decodeURIComponent(reloadedChatgpt?.href ?? '')).toContain('https://habit-pulse.lovable.app/preview')
  })

  it('ignores another org MCP marker, enforces the 10-minute polling deadline across visibility changes, and hides detected badge on preview failure', async () => {
    vi.useFakeTimers()
    orgState.organizations = [{ gid: 'org-123', name: 'Acme' }]
    mainState.user.onboarding = {
      mobile_mcp_connected_at: '2026-12-14T16:00:00.000Z',
      mobile_mcp_connected_org_id: 'org-other',
    }
    mocks.invokeCapgoApi.mockImplementation(async (path: string) => {
      if (path === 'private/website_preview')
        return { data: null, error: new Error('network error') }
      return { data: { configured: false }, error: null }
    })
    mocks.createOnboardingAppWithFallbackIds.mockResolvedValue({
      ok: true,
      usedAppId: 'com.acme.myshop',
      app: { app_id: 'com.acme.myshop', name: 'My Shop' },
    })
    mocks.bundlePoll.mockResolvedValue({ data: [], error: null })
    mocks.bundleMetaPoll.mockResolvedValue({ data: [], error: null })
    mocks.buildPoll.mockResolvedValue({ data: [], error: null })

    const container = mountComponent()
    container.querySelector<HTMLButtonElement>('[data-test="onboarding-mobile-path-vibe-coded"]')?.click()
    await nextTick()
    await vi.advanceTimersByTimeAsync(10)

    const repoInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-mobile-vibe-repo-input"]')!
    repoInput.value = 'my-shop.vercel.app'
    repoInput.dispatchEvent(new Event('input'))
    await nextTick()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-website-detected"]')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(500)
    await nextTick()
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-website-detected"]')).toBeNull()

    container.querySelector<HTMLFormElement>('[data-test="onboarding-mobile-vibe-workspace"]')!
      .dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.advanceTimersByTimeAsync(50)
    await nextTick()

    // MCP marker from org-other must NOT mark org-123 connected.
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-status-mcp"]')?.textContent).toContain('onboarding-mobile-vibe-status-mcp-waiting')
    expect(container.querySelector('[data-test="onboarding-mobile-vibe-status-release"]')?.textContent).toContain('onboarding-mobile-vibe-status-release-waiting')

    // Hidden tab skips DB queries.
    const pollsBeforeHidden = mocks.userOnboardingPoll.mock.calls.length
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(mocks.userOnboardingPoll.mock.calls.length).toBe(pollsBeforeHidden)

    // Advance past the 10-minute deadline: visibilitychange must NOT restart polling.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const pollsAfterExpiry = mocks.userOnboardingPoll.mock.calls.length
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.userOnboardingPoll.mock.calls.length).toBe(pollsAfterExpiry)

    unmountComponent()
  })
})
