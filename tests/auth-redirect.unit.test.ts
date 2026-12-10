// @vitest-environment happy-dom

import type { App, Component } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import ForgotPasswordPage from '../src/pages/forgot_password.vue'
import LoginPage from '../src/pages/login.vue'
import OnboardingSetPasswordPage from '../src/pages/onboarding/set_password.vue'
import RegisterPage from '../src/pages/register.vue'
import { buildAuthRedirectUrl, resolveAuthRedirectOrigin } from '../src/utils/authRedirect'

const mocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  route: {
    path: '/login',
    fullPath: '/login',
    hash: '',
    query: {} as Record<string, string>,
  },
  router: {
    push: vi.fn(),
    replace: vi.fn(),
    currentRoute: {
      value: {
        query: {} as Record<string, string>,
      },
    },
  },
  main: {
    user: { id: 'user-1', email: 'mobile-user@example.com' } as { id: string, email: string } | null,
    auth: {
      id: 'user-1',
      aud: 'authenticated',
      email: 'mobile-user@example.com',
      created_at: '2026-01-01T00:00:00Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { signup_auth_method: 'passwordless' },
    } as Record<string, any> | null,
  },
  dialog: {
    showDialog: false,
    dialogOptions: null as Record<string, any> | null,
    openDialog: vi.fn(),
    onDialogDismiss: vi.fn(async () => false),
  },
  auth: {
    getClaims: vi.fn(),
    getSession: vi.fn(),
    getSettings: vi.fn(),
    signInWithOtp: vi.fn(),
    signInWithOAuth: vi.fn(),
    signInWithSSO: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
    mfa: {
      getAuthenticatorAssuranceLevel: vi.fn(),
      listFactors: vi.fn(),
      challenge: vi.fn(),
      verify: vi.fn(),
    },
  },
  toast: { success: vi.fn(), error: vi.fn() },
  hideLoader: vi.fn(),
  openSupport: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.isNativePlatform(),
  },
}))
vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => mocks.router,
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => mocks.main }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => mocks.dialog }))
vi.mock('~/services/console', () => ({
  autoAuth: vi.fn(async () => null),
  getConsoleApiHost: () => 'https://api.capgo.app',
  hashEmail: vi.fn(async () => 'hashed'),
  useConsole: () => ({
    auth: mocks.auth,
  }),
}))
vi.mock('~/services/loader', () => ({ hideLoader: mocks.hideLoader }))
vi.mock('~/services/support', () => ({ openSupport: mocks.openSupport }))
vi.mock('vue-sonner', () => ({ toast: mocks.toast }))
vi.mock('~/components/VueTurnstile.vue', () => ({
  default: defineComponent({
    props: ['modelValue', 'siteKey'],
    emits: ['update:modelValue', 'error', 'unsupported', 'expired'],
    setup(_, { emit, expose }) {
      expose({
        reset() {
          emit('update:modelValue', '')
        },
      })
      return () => h('div', { 'data-test': 'turnstile' })
    },
  }),
}))

const apps: App[] = []

async function mountComponent(component: Component) {
  const app = createApp(component)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('RouterLink', defineComponent({ setup: (_, { slots }) => () => h('a', slots.default?.()) }))
  app.component('Spinner', { render: () => h('div') })
  app.component('CapgoLoader', { render: () => h('div') })
  app.component('CapgoWordtype', { render: () => h('div') })
  app.component('LangSelector', { render: () => h('div') })
  app.component('AuthPageShell', defineComponent({
    setup(_, { slots }) {
      return () => h('div', [slots.default?.(), slots.footer?.()])
    },
  }))
  const container = document.createElement('div')
  document.body.appendChild(container)
  app.mount(container)
  apps.push(app)
  await nextTick()
  return container
}

function setWindowLocationOrigin(origin: string, host = 'localhost') {
  const locationMock = {
    origin,
    host,
    hostname: host.split(':')[0],
    href: origin === 'null' ? 'capacitor://localhost/login' : `${origin}/login`,
    pathname: '/login',
    search: '',
    hash: '',
    assign: vi.fn(),
  }
  vi.stubGlobal('location', locationMock)
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: locationMock,
  })
}

const originalWindowLocationDescriptor = Object.getOwnPropertyDescriptor(window, 'location')

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VITE_APP_URL', 'https://console.capgo.app')
  vi.stubEnv('VITE_CAPTCHA_KEY', '')
  mocks.isNativePlatform.mockReturnValue(false)
  mocks.route.path = '/login'
  mocks.route.fullPath = '/login'
  mocks.route.hash = ''
  mocks.route.query = {}
  mocks.router.currentRoute.value.query = {}
  mocks.auth.getClaims.mockResolvedValue({ data: { claims: null }, error: null })
  mocks.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  mocks.auth.getSettings.mockResolvedValue({ data: { external: { github: true } }, error: null })
  mocks.auth.signInWithOtp.mockResolvedValue({ data: {}, error: null })
  mocks.auth.signInWithOAuth.mockResolvedValue({ data: { provider: 'github', url: 'https://api.capgo.app/auth' }, error: null })
  mocks.auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null })
  mocks.auth.updateUser.mockResolvedValue({
    data: { user: null },
    error: { code: 'current_password_required', message: 'Current password required' },
  })
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ has_sso: false, enforce_sso: false }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })))
})

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.replaceChildren()
  if (originalWindowLocationDescriptor)
    Object.defineProperty(window, 'location', originalWindowLocationDescriptor)
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('authRedirect origin and URL helpers', () => {
  it('selects configured appUrl on native Capacitor platforms even when iOS location.origin is null', () => {
    mocks.isNativePlatform.mockReturnValue(true)
    setWindowLocationOrigin('null', 'localhost')
    vi.stubEnv('VITE_APP_URL', 'https://console.capgo.app/')

    expect(resolveAuthRedirectOrigin()).toBe('https://console.capgo.app')
    expect(buildAuthRedirectUrl('/login')).toBe('https://console.capgo.app/login')
    expect(buildAuthRedirectUrl('/login', { to: '/apps' })).toBe('https://console.capgo.app/login?to=%2Fapps')
    expect(buildAuthRedirectUrl('/forgot_password?step=2')).toBe('https://console.capgo.app/forgot_password?step=2')
  })

  it('selects configured appUrl on native Android instead of the local WebView origin', () => {
    mocks.isNativePlatform.mockReturnValue(true)
    setWindowLocationOrigin('https://localhost', 'localhost')
    vi.stubEnv('VITE_APP_URL', 'https://preprod.console.capgo.app')

    expect(resolveAuthRedirectOrigin()).toBe('https://preprod.console.capgo.app')
    expect(buildAuthRedirectUrl('/onboarding/set_password')).toBe('https://preprod.console.capgo.app/onboarding/set_password')
  })

  it('falls back to configured appUrl when a non-native WebView reports a null or non-http(s) origin', () => {
    mocks.isNativePlatform.mockReturnValue(false)
    vi.stubEnv('VITE_APP_URL', 'https://console.capgo.app')

    setWindowLocationOrigin('null', 'localhost')
    expect(resolveAuthRedirectOrigin()).toBe('https://console.capgo.app')
    expect(buildAuthRedirectUrl('/login')).toBe('https://console.capgo.app/login')

    setWindowLocationOrigin('capacitor://localhost', 'localhost')
    expect(resolveAuthRedirectOrigin()).toBe('https://console.capgo.app')
  })

  it('selects window.location.origin on web platforms', () => {
    mocks.isNativePlatform.mockReturnValue(false)
    vi.stubEnv('VITE_APP_URL', 'https://console.capgo.app')

    setWindowLocationOrigin('https://console.capgo.app', 'console.capgo.app')
    expect(resolveAuthRedirectOrigin()).toBe('https://console.capgo.app')
    expect(buildAuthRedirectUrl('/login', { to: undefined })).toBe('https://console.capgo.app/login')

    setWindowLocationOrigin('https://console.capgo.com.cn', 'console.capgo.com.cn')
    expect(resolveAuthRedirectOrigin()).toBe('https://console.capgo.com.cn')
    expect(buildAuthRedirectUrl('/login', { to: '/dashboard' })).toBe('https://console.capgo.com.cn/login?to=%2Fdashboard')
  })

  it('falls back to https://console.capgo.app when native appUrl is unset', () => {
    mocks.isNativePlatform.mockReturnValue(true)
    setWindowLocationOrigin('null', 'localhost')
    vi.stubEnv('VITE_APP_URL', '')

    expect(resolveAuthRedirectOrigin()).toBe('https://console.capgo.app')
  })
})

describe('native auth flows use configured web origin without throwing', () => {
  it('sends magic-link OTP and GitHub OAuth from login.vue with configured appUrl on iOS capacitor://localhost', async () => {
    mocks.isNativePlatform.mockReturnValue(true)
    setWindowLocationOrigin('null', 'localhost')
    mocks.route.path = '/login'
    mocks.route.fullPath = '/login?to=%2Fapps'
    mocks.route.query = { to: '/apps' }

    const container = await mountComponent(LoginPage)
    await vi.waitFor(() => {
      const githubBtn = container.querySelector<HTMLButtonElement>('[data-test="login-github"]')
      expect(githubBtn?.disabled).toBe(false)
    })

    const emailInput = container.querySelector<HTMLInputElement>('input[name="email"]')!
    emailInput.value = 'mobile-user@example.com'
    emailInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const magicLinkBtn = container.querySelector<HTMLButtonElement>('[data-test="login-magic-link-direct"]')!
    magicLinkBtn.click()
    await vi.waitFor(() => expect(mocks.auth.signInWithOtp).toHaveBeenCalledOnce())
    expect(mocks.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'mobile-user@example.com',
      options: {
        shouldCreateUser: false,
        emailRedirectTo: 'https://console.capgo.app/login?to=%2Fapps',
        captchaToken: '',
      },
    })

    const githubBtn = container.querySelector<HTMLButtonElement>('[data-test="login-github"]')!
    githubBtn.click()
    await nextTick()
    expect(mocks.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'github',
      options: { redirectTo: 'https://console.capgo.app/login?to=%2Fapps' },
    })
  })

  it('uses configured appUrl for GitHub OAuth from register.vue on native platforms', async () => {
    mocks.isNativePlatform.mockReturnValue(true)
    setWindowLocationOrigin('null', 'localhost')
    mocks.route.path = '/register'
    mocks.route.fullPath = '/register'

    const container = await mountComponent(RegisterPage)
    const githubBtn = container.querySelector<HTMLButtonElement>('[data-test="register-github"]')!
    githubBtn.click()
    await nextTick()

    expect(mocks.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'github',
      options: { redirectTo: 'https://console.capgo.app/login?to=%2Fdashboard' },
    })
  })

  it('uses configured appUrl for forgot_password.vue and onboarding/set_password.vue recovery emails on native platforms', async () => {
    mocks.isNativePlatform.mockReturnValue(true)
    setWindowLocationOrigin('null', 'localhost')

    mocks.route.path = '/forgot_password'
    mocks.route.fullPath = '/forgot_password'
    const forgotContainer = await mountComponent(ForgotPasswordPage)
    const emailInput = forgotContainer.querySelector<HTMLInputElement>('input[name="email"]')!
    emailInput.value = 'mobile-user@example.com'
    emailInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    forgotContainer.querySelector<HTMLFormElement>('#forgot-password')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith('mobile-user@example.com', {
      redirectTo: 'https://console.capgo.app/forgot_password?step=2',
      captchaToken: '',
    })

    mocks.auth.resetPasswordForEmail.mockClear()
    mocks.route.path = '/onboarding/set_password'
    mocks.route.fullPath = '/onboarding/set_password'
    mocks.auth.getSession.mockResolvedValue({ data: { session: { user: mocks.main.auth } }, error: null })
    const setPasswordContainer = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalledOnce())
    const passwordInput = setPasswordContainer.querySelector<HTMLInputElement>('input[name="password"]')!
    const confirmInput = setPasswordContainer.querySelector<HTMLInputElement>('input[name="password_confirm"]')!
    passwordInput.value = 'StrongPass1!'
    passwordInput.dispatchEvent(new Event('input', { bubbles: true }))
    confirmInput.value = 'StrongPass1!'
    confirmInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    setPasswordContainer.querySelector<HTMLFormElement>('#set-password')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith('mobile-user@example.com', {
      redirectTo: 'https://console.capgo.app/onboarding/set_password',
    })
  })
})
