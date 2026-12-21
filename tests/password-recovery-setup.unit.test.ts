// @vitest-environment happy-dom

import type { App, Component } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import ForgotPasswordPage from '../src/pages/forgot_password.vue'
import OnboardingSetPasswordPage from '../src/pages/onboarding/set_password.vue'
import ChangePasswordPage from '../src/pages/settings/account/ChangePassword.vue'
import { needsPasswordSetup } from '../src/utils/passwordSetup'

const mocks = vi.hoisted(() => ({
  route: {
    path: '/onboarding/set_password',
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
    user: { id: 'user-1', email: 'passwordless-test@example.com' } as { id: string, email: string } | null,
    auth: {
      id: 'user-1',
      aud: 'authenticated',
      email: 'passwordless-test@example.com',
      created_at: '2026-01-01T00:00:00Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { signup_auth_method: 'passwordless' },
    } as Record<string, any> | null,
    authGeneration: 0,
  },
  organization: {
    currentOrganization: {
      gid: 'org-1',
      password_policy_config: { enabled: false },
      password_has_access: true,
    } as Record<string, any> | null,
    fetchOrganizations: vi.fn(),
  },
  dialog: {
    showDialog: false,
    dialogOptions: null as Record<string, any> | null,
    openDialog: vi.fn(),
    onDialogDismiss: vi.fn(async () => false),
  },
  display: {
    NavTitle: '',
  },
  auth: {
    getSession: vi.fn(),
    setSession: vi.fn(),
    refreshSession: vi.fn(),
    exchangeCodeForSession: vi.fn(),
    updateUser: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    signOut: vi.fn(),
    signInWithPassword: vi.fn(),
    mfa: {
      getAuthenticatorAssuranceLevel: vi.fn(),
      listFactors: vi.fn(),
      challenge: vi.fn(),
      verify: vi.fn(),
    },
  },
  captchaFallback: vi.fn(async (_email: string, _purpose: string, _redirectTo?: string) => ({ data: { status: 'ok' }, error: null })),
  resetCaptcha: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  openSupport: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => mocks.router,
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => mocks.main }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => mocks.organization }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => mocks.dialog }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => mocks.display }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    auth: mocks.auth,
  }),
}))
vi.mock('~/services/consoleCaptchaFallback', () => ({
  requestConsoleCaptchaFallbackEmail: mocks.captchaFallback,
}))
vi.mock('~/services/support', () => ({ openSupport: mocks.openSupport }))
vi.mock('vue-sonner', () => ({ toast: mocks.toast }))
vi.mock('~/components/VueTurnstile.vue', () => ({
  default: defineComponent({
    props: ['modelValue', 'siteKey'],
    emits: ['update:modelValue', 'error', 'unsupported', 'expired'],
    setup(props, { emit, expose }) {
      expose({
        reset() {
          mocks.resetCaptcha()
          emit('update:modelValue', '')
        },
      })
      return () => h('div', [
        h('input', {
          'data-test': 'captcha',
          'data-site-key': props.siteKey,
          'value': props.modelValue,
          'onInput': (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value),
        }),
        ...(['error', 'unsupported', 'expired'] as const).map(event => h('button', {
          type: 'button',
          'data-test': `captcha-${event}`,
          onClick: () => emit(event),
        }, `CAPTCHA ${event}`)),
      ])
    },
  }),
}))

const apps: App[] = []

async function mountComponent(component: Component) {
  const app = createApp(component)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('RouterLink', defineComponent({ setup: (_, { slots }) => () => h('a', slots.default?.()) }))
  app.component('Spinner', { render: () => h('div', { 'data-test': 'spinner' }) })
  app.component('CapgoLoader', { render: () => h('div', { 'data-test': 'loader' }) })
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

async function fillNewPasswordFields(container: HTMLElement, value = 'StrongPass1!') {
  const passwordInput = container.querySelector<HTMLInputElement>('input[name="password"]')!
  const confirmInput = container.querySelector<HTMLInputElement>('input[name="password_confirm"]')!
  passwordInput.value = value
  passwordInput.dispatchEvent(new Event('input', { bubbles: true }))
  confirmInput.value = value
  confirmInput.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

async function completeCaptcha(container: HTMLElement, token = 'solved-turnstile-token') {
  const input = container.querySelector<HTMLInputElement>('[data-test="captcha"]')!
  input.value = token
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

async function submitForm(container: HTMLElement, selector: string) {
  const form = container.querySelector<HTMLFormElement>(selector)!
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await nextTick()
}

function makePasswordlessAuthUser() {
  return reactive({
    id: 'user-1',
    aud: 'authenticated',
    email: 'passwordless-test@example.com',
    created_at: '2026-01-01T00:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { signup_auth_method: 'passwordless' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VITE_CAPTCHA_KEY', 'test-site-key')
  window.history.replaceState({}, '', '/')
  mocks.route.path = '/onboarding/set_password'
  mocks.route.hash = ''
  mocks.route.query = {}
  mocks.router.currentRoute.value.query = {}
  mocks.organization.currentOrganization = {
    gid: 'org-1',
    password_policy_config: { enabled: false },
    password_has_access: true,
  }
  mocks.main.user = { id: 'user-1', email: 'passwordless-test@example.com' }
  mocks.main.auth = makePasswordlessAuthUser()
  mocks.auth.getSession.mockResolvedValue({
    data: { session: { user: mocks.main.auth } },
    error: null,
  })
  mocks.auth.setSession.mockResolvedValue({
    data: { user: mocks.main.auth, session: { user: mocks.main.auth } },
    error: null,
  })
  mocks.auth.refreshSession.mockResolvedValue({
    data: { user: mocks.main.auth, session: { user: mocks.main.auth } },
    error: null,
  })
  mocks.auth.exchangeCodeForSession.mockResolvedValue({
    data: { user: mocks.main.auth, session: { user: mocks.main.auth } },
    error: null,
  })
  mocks.auth.updateUser.mockResolvedValue({
    data: { user: null },
    error: { code: 'current_password_required', message: 'Current password required' },
  })
  mocks.auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null })
  mocks.auth.signOut.mockResolvedValue({ error: null })
  mocks.auth.mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
    data: { currentLevel: 'aal1', nextLevel: 'aal1' },
    error: null,
  })
  mocks.captchaFallback.mockResolvedValue({ data: { status: 'ok' }, error: null })
})

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.replaceChildren()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('forgot_password.vue recovery metadata recording', () => {
  it('records password_set_at and signup_auth_method=password so needsPasswordSetup becomes false', async () => {
    mocks.route.path = '/forgot_password'
    mocks.route.hash = '#access_token=recovery-access&refresh_token=recovery-refresh&type=recovery'
    mocks.route.query = { step: '2' }
    mocks.router.currentRoute.value.query = { step: '2' }

    mocks.auth.updateUser.mockImplementationOnce(async ({ data }: { password: string, data?: Record<string, unknown> }) => ({
      data: {
        user: {
          ...mocks.main.auth,
          user_metadata: {
            ...mocks.main.auth?.user_metadata,
            ...data,
          },
        },
      },
      error: null,
    }))

    const container = await mountComponent(ForgotPasswordPage)
    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#forgot-password')

    await vi.waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/dashboard'))
    expect(mocks.auth.setSession).toHaveBeenCalledWith({
      access_token: 'recovery-access',
      refresh_token: 'recovery-refresh',
    })
    const updatePayload = mocks.auth.updateUser.mock.calls[0][0]
    expect(updatePayload.password).toBe('StrongPass1!')
    expect(updatePayload.data).toMatchObject({
      signup_auth_method: 'password',
      password_set_at: expect.any(String),
    })
    expect(needsPasswordSetup(mocks.main.auth as any)).toBe(false)
  })

  it('updates local mainStore.auth metadata even when updateUser omits data.user', async () => {
    mocks.route.path = '/forgot_password'
    mocks.route.query = { step: '2', code: 'pkce-code' }
    mocks.router.currentRoute.value.query = { step: '2', code: 'pkce-code' }
    window.history.replaceState({}, '', '/forgot_password?step=2&code=pkce-code')

    mocks.auth.updateUser.mockResolvedValueOnce({ data: { user: null }, error: null })

    const container = await mountComponent(ForgotPasswordPage)
    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#forgot-password')

    await vi.waitFor(() => expect(mocks.auth.exchangeCodeForSession).toHaveBeenCalledWith('pkce-code'))
    await vi.waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/dashboard'))
    expect(needsPasswordSetup(mocks.main.auth as any)).toBe(false)
    expect(mocks.main.auth?.user_metadata?.signup_auth_method).toBe('password')
    expect(mocks.main.auth?.user_metadata?.password_set_at).toEqual(expect.any(String))
  })
  it('does not apply the updated user when the session switched to another account', async () => {
    mocks.route.path = '/forgot_password'
    mocks.route.hash = '#access_token=recovery-access&refresh_token=recovery-refresh&type=recovery'
    mocks.route.query = { step: '2' }
    mocks.router.currentRoute.value.query = { step: '2' }

    const originalAuth = mocks.main.auth
    mocks.auth.updateUser.mockImplementationOnce(async ({ data }: { password: string, data?: Record<string, unknown> }) => {
      mocks.auth.getSession.mockResolvedValue({
        data: { session: { user: { ...originalAuth, id: 'user-2', email: 'account-b@example.com' } } },
        error: null,
      })
      return {
        data: { user: { ...originalAuth, user_metadata: { ...originalAuth?.user_metadata, ...data } } },
        error: null,
      }
    })

    const container = await mountComponent(ForgotPasswordPage)
    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#forgot-password')

    await vi.waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/dashboard'))
    expect(mocks.main.auth).toBe(originalAuth)
    expect(mocks.main.auth?.user_metadata?.signup_auth_method).not.toBe('password')
  })
})

describe('onboarding/set_password.vue recovery fallback for signed-in users', () => {
  it('blocks setup-email fallback until Turnstile finishes, then sends resetPasswordForEmail with captchaToken', async () => {
    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalledOnce())
    expect(container.querySelector('[data-site-key="test-site-key"]')).not.toBeNull()

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')

    await vi.waitFor(() => expect(mocks.auth.updateUser).toHaveBeenCalledOnce())
    expect(mocks.auth.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(container.querySelector('[data-test="password-setup-captcha-verifying"]')?.textContent?.trim()).toBe(messages['login-captcha-verifying'])
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="set-password-submit"]')!
    expect(submitBtn.disabled).toBe(true)
    expect(submitBtn.textContent?.trim()).toBe(messages['passwordless-send-setup-link'])

    await completeCaptcha(container, 'solved-onboarding-token')
    expect(submitBtn.disabled).toBe(false)
    expect(container.querySelector('[data-test="password-setup-captcha-verifying"]')).toBeNull()

    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.auth.updateUser).toHaveBeenCalledOnce()
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
      captchaToken: 'solved-onboarding-token',
    })
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
    expect(container.querySelector('[data-test="password-setup-link-sent"]')?.textContent?.trim()).toBe(messages['passwordless-setup-link-sent'])
  })

  it('immediately sends recovery email when Turnstile already solved before reauthentication_needed', async () => {
    mocks.auth.updateUser.mockResolvedValueOnce({
      data: { user: null },
      error: { code: 'reauthentication_needed', message: 'Reauthentication required' },
    })
    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalledOnce())
    await completeCaptcha(container, 'pre-solved-token')
    await fillNewPasswordFields(container, 'StrongPass1!')

    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
      captchaToken: 'pre-solved-token',
    })
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it.each(['error', 'unsupported'])('uses the verified email-fallback endpoint when Turnstile emits %s', async (event) => {
    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalledOnce())
    container.querySelector<HTMLButtonElement>(`[data-test="captcha-${event}"]`)!.click()
    await nextTick()
    await fillNewPasswordFields(container, 'StrongPass1!')

    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.captchaFallback).toHaveBeenCalledOnce())
    expect(mocks.captchaFallback).toHaveBeenCalledWith(
      'passwordless-test@example.com',
      'recover',
      `${window.location.origin}/onboarding/set_password`,
    )
    expect(mocks.auth.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it('restores recovery sessions via setSession and completes password setup without CAPTCHA', async () => {
    mocks.route.hash = '#access_token=rec-access&refresh_token=rec-refresh&type=recovery'
    mocks.auth.updateUser.mockImplementationOnce(async ({ data }: { password: string, data?: Record<string, unknown> }) => ({
      data: {
        user: {
          ...mocks.main.auth,
          user_metadata: {
            ...mocks.main.auth?.user_metadata,
            ...data,
          },
        },
      },
      error: null,
    }))

    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.setSession).toHaveBeenCalledWith({
      access_token: 'rec-access',
      refresh_token: 'rec-refresh',
    }))
    expect(container.querySelector('[data-test="captcha"]')).toBeNull()

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')

    await vi.waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(needsPasswordSetup(mocks.main.auth as any)).toBe(false)
    expect(mocks.auth.resetPasswordForEmail).not.toHaveBeenCalled()
  })

  it('clears expired Turnstile token, resets after captcha_failed, and retries with a fresh token', async () => {
    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalledOnce())
    await completeCaptcha(container, 'expired-token')
    container.querySelector<HTMLButtonElement>('[data-test="captcha-expired"]')!.click()
    await nextTick()

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="set-password-submit"]')!
    await vi.waitFor(() => expect(submitBtn.textContent?.trim()).toBe(messages['passwordless-send-setup-link']))
    expect(mocks.auth.resetPasswordForEmail).not.toHaveBeenCalled()

    mocks.auth.resetPasswordForEmail.mockResolvedValueOnce({
      data: null,
      error: { code: 'captcha_failed', message: 'captcha protection: request disallowed' },
    })
    await completeCaptcha(container, 'rejected-token')
    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(container.textContent).toContain(messages['captcha-fail']))
    expect(mocks.resetCaptcha).toHaveBeenCalledTimes(2)

    await completeCaptcha(container, 'fresh-token')
    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent']))
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenLastCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
      captchaToken: 'fresh-token',
    })
  })

  it('sends recovery email without captchaToken when CAPTCHA is disabled', async () => {
    vi.stubEnv('VITE_CAPTCHA_KEY', '')
    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.getSession).toHaveBeenCalledOnce())
    expect(container.querySelector('[data-test="captcha"]')).toBeNull()

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
    })
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it('supports PKCE ?code= recovery sessions on /onboarding/set_password', async () => {
    mocks.route.query = { code: 'pkce-onboarding-code' }
    mocks.auth.updateUser.mockResolvedValueOnce({ data: { user: null }, error: null })

    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.exchangeCodeForSession).toHaveBeenCalledWith('pkce-onboarding-code'))
    expect(container.querySelector('[data-test="captcha"]')).toBeNull()

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(needsPasswordSetup(mocks.main.auth as any)).toBe(false)
  })

  it('blocks submission while PKCE ?code= exchange is pending and allows submission once exchange succeeds', async () => {
    mocks.route.query = { code: 'pending-pkce-code' }
    mocks.main.auth = null
    mocks.main.user = null
    let resolveExchange!: (value: { data: { user: Record<string, any>, session: { user: Record<string, any> } }, error: null }) => void
    mocks.auth.exchangeCodeForSession.mockImplementationOnce(() => new Promise((resolve) => {
      resolveExchange = resolve
    }))
    mocks.auth.updateUser.mockResolvedValueOnce({ data: { user: null }, error: null })

    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(mocks.auth.exchangeCodeForSession).toHaveBeenCalledWith('pending-pkce-code'))

    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="set-password-submit"]')!
    expect(submitBtn.disabled).toBe(true)

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')
    expect(mocks.auth.updateUser).not.toHaveBeenCalled()

    const recoveredUser = makePasswordlessAuthUser()
    resolveExchange({ data: { user: recoveredUser, session: { user: recoveredUser } }, error: null })
    await vi.waitFor(() => expect(submitBtn.disabled).toBe(false))

    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.auth.updateUser).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
  })

  it('keeps submission blocked when recovery-session restoration fails', async () => {
    mocks.route.query = { code: 'expired-pkce-code' }
    mocks.main.auth = null
    mocks.main.user = null
    mocks.auth.exchangeCodeForSession.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Recovery link expired' },
    })

    const container = await mountComponent(OnboardingSetPasswordPage)
    await vi.waitFor(() => expect(container.textContent).toContain('Recovery link expired'))

    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="set-password-submit"]')!
    expect(submitBtn.disabled).toBe(true)

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')
    expect(mocks.auth.updateUser).not.toHaveBeenCalled()
    expect(submitBtn.disabled).toBe(true)
  })

  it('allows direct password setup for an already-initialized signed-in session', async () => {
    mocks.auth.updateUser.mockResolvedValueOnce({
      data: {
        user: {
          ...mocks.main.auth,
          user_metadata: { signup_auth_method: 'password', password_set_at: '2026-12-10T21:00:00Z' },
        },
      },
      error: null,
    })

    const container = await mountComponent(OnboardingSetPasswordPage)
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="set-password-submit"]')!
    await vi.waitFor(() => expect(submitBtn.disabled).toBe(false))

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#set-password')
    await vi.waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith('/dashboard'))
    expect(mocks.auth.updateUser).toHaveBeenCalledOnce()
    expect(needsPasswordSetup(mocks.main.auth as any)).toBe(false)
  })
})

describe('ChangePassword.vue CAPTCHA verification for passwordless setup-email fallback', () => {
  it('blocks setup-email fallback until Turnstile finishes, then sends resetPasswordForEmail with captchaToken', async () => {
    mocks.route.path = '/settings/account/change-password'
    const container = await mountComponent(ChangePasswordPage)
    const manualBtn = container.querySelector<HTMLButtonElement>('[data-test="passwordless-send-setup-link"]')!
    expect(manualBtn.disabled).toBe(true)
    expect(container.querySelector('[data-test="password-setup-captcha-verifying"]')?.textContent?.trim()).toBe(messages['login-captcha-verifying'])

    await fillNewPasswordFields(container, 'StrongPass1!')
    await submitForm(container, '#change-pass')
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="change-password-submit"]')!
    await vi.waitFor(() => expect(submitBtn.textContent?.trim()).toBe(messages['passwordless-send-setup-link']))
    expect(mocks.auth.updateUser).toHaveBeenCalledOnce()
    expect(mocks.auth.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(submitBtn.disabled).toBe(true)

    await completeCaptcha(container, 'change-pass-token')
    expect(manualBtn.disabled).toBe(false)
    expect(submitBtn.disabled).toBe(false)

    await submitForm(container, '#change-pass')
    await vi.waitFor(() => expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.auth.updateUser).toHaveBeenCalledOnce()
    expect(mocks.auth.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/forgot_password?step=2`,
      captchaToken: 'change-pass-token',
    })
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it.each(['error', 'unsupported'])('uses the verified email-fallback endpoint in ChangePassword when Turnstile emits %s', async (event) => {
    mocks.route.path = '/settings/account/change-password'
    const container = await mountComponent(ChangePasswordPage)
    container.querySelector<HTMLButtonElement>(`[data-test="captcha-${event}"]`)!.click()
    await nextTick()

    const manualBtn = container.querySelector<HTMLButtonElement>('[data-test="passwordless-send-setup-link"]')!
    expect(manualBtn.disabled).toBe(false)
    manualBtn.click()
    await nextTick()

    await vi.waitFor(() => expect(mocks.captchaFallback).toHaveBeenCalledOnce())
    expect(mocks.captchaFallback).toHaveBeenCalledWith(
      'passwordless-test@example.com',
      'recover',
      `${window.location.origin}/forgot_password?step=2`,
    )
    expect(mocks.auth.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it('resets Turnstile and reports captcha-fail when resetPasswordForEmail fails CAPTCHA in ChangePassword', async () => {
    mocks.route.path = '/settings/account/change-password'
    mocks.auth.resetPasswordForEmail.mockResolvedValueOnce({
      data: null,
      error: { code: 'captcha_failed', message: 'captcha protection: request disallowed' },
    })
    const container = await mountComponent(ChangePasswordPage)
    await completeCaptcha(container, 'bad-token')

    const manualBtn = container.querySelector<HTMLButtonElement>('[data-test="passwordless-send-setup-link"]')!
    manualBtn.click()
    await nextTick()

    await vi.waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(messages['captcha-fail']))
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(container.textContent).toContain(messages['captcha-fail'])
  })

  it('derives passwordrules from the effective organization password policy (e.g. min_length: 24)', async () => {
    mocks.route.path = '/settings/account/change-password'
    mocks.organization.currentOrganization = {
      gid: 'org-strict',
      password_policy_config: {
        enabled: true,
        min_length: 24,
        require_uppercase: true,
        require_number: true,
        require_special: false,
      },
      password_has_access: true,
    }

    const container = await mountComponent(ChangePasswordPage)
    const passwordInput = container.querySelector<HTMLInputElement>('input[name="password"]')!
    expect(passwordInput.getAttribute('passwordrules')).toBe('minlength: 24; required: lower; required: upper; required: digit;')
  })
})
