// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import SetPasswordPrompt from '../src/components/dashboard/SetPasswordPrompt.vue'
import { isPasswordSetupPromptDismissed } from '../src/utils/passwordSetup'

const mocks = vi.hoisted(() => ({
  route: { path: '/dashboard' },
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
  getSession: vi.fn(),
  updateUser: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  captchaFallback: vi.fn(async (_email: string, _purpose: string, _redirectTo?: string) => ({ data: { status: 'ok' }, error: null })),
  resetCaptcha: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}))

const reactiveMain = reactive(mocks.main)

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => reactiveMain }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    auth: {
      getSession: mocks.getSession,
      updateUser: mocks.updateUser,
      resetPasswordForEmail: mocks.resetPasswordForEmail,
    },
  }),
}))
vi.mock('~/services/consoleCaptchaFallback', () => ({
  requestConsoleCaptchaFallbackEmail: mocks.captchaFallback,
}))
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

async function mountPrompt() {
  const app = createApp(SetPasswordPrompt)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('RouterLink', defineComponent({ setup: (_, { slots }) => () => h('a', slots.default?.()) }))
  app.component('Spinner', { render: () => h('div', { 'data-test': 'spinner' }) })
  const container = document.createElement('div')
  document.body.appendChild(container)
  app.mount(container)
  apps.push(app)
  await nextTick()
  return container
}

async function openAndFillForm(container: HTMLElement) {
  const openBtn = container.querySelector<HTMLButtonElement>('[data-test="open-password-setup-form"]')!
  openBtn.click()
  await nextTick()

  const passwordInput = container.querySelector<HTMLInputElement>('input[name="password"]')!
  const confirmInput = container.querySelector<HTMLInputElement>('input[name="password_confirm"]')!
  passwordInput.value = 'StrongPass1!'
  passwordInput.dispatchEvent(new Event('input', { bubbles: true }))
  confirmInput.value = 'StrongPass1!'
  confirmInput.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

async function completeCaptcha(container: HTMLElement, token = 'test-captcha-token') {
  const input = container.querySelector<HTMLInputElement>('[data-test="captcha"]')!
  input.value = token
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

async function submitForm(container: HTMLElement) {
  const form = container.querySelector<HTMLFormElement>('[data-test="password-setup-form"]')!
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.stubEnv('VITE_CAPTCHA_KEY', 'test-site-key')
  mocks.route.path = '/dashboard'
  reactiveMain.user = { id: 'user-1', email: 'passwordless-test@example.com' }
  reactiveMain.auth = {
    id: 'user-1',
    aud: 'authenticated',
    email: 'passwordless-test@example.com',
    created_at: '2026-01-01T00:00:00Z',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { signup_auth_method: 'passwordless' },
  }
  reactiveMain.authGeneration = 0
  mocks.updateUser.mockResolvedValue({
    data: { user: null },
    error: { code: 'current_password_required', message: 'Current password required' },
  })
  mocks.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null })
  mocks.captchaFallback.mockResolvedValue({ data: { status: 'ok' }, error: null })
})

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.replaceChildren()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('SetPasswordPrompt CAPTCHA verification for setup-email fallback', () => {
  it('blocks the setup-email fallback until Turnstile finishes, then sends resetPasswordForEmail with captchaToken', async () => {
    const container = await mountPrompt()
    await openAndFillForm(container)
    expect(container.querySelector('[data-site-key="test-site-key"]')).not.toBeNull()

    // Submit before Turnstile produces a token: must not call resetPasswordForEmail without captchaToken.
    await submitForm(container)
    await vi.waitFor(() => expect(mocks.updateUser).toHaveBeenCalledOnce())
    expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(container.querySelector('[data-test="password-setup-captcha-verifying"]')?.textContent?.trim()).toBe(messages['login-captcha-verifying'])
    expect(container.querySelector('[role="alert"]')).toBeNull()
    const submitBtn = container.querySelector<HTMLButtonElement>('[data-test="prompt-save-password"]')!
    expect(submitBtn.disabled).toBe(true)

    // Once Turnstile emits a token, the verifying status clears and submitting sends the setup email with captchaToken.
    await completeCaptcha(container, 'solved-turnstile-token')
    expect(submitBtn.disabled).toBe(false)
    expect(container.querySelector('[data-test="password-setup-captcha-verifying"]')).toBeNull()

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.updateUser).toHaveBeenCalledOnce()
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
      captchaToken: 'solved-turnstile-token',
    })
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
    expect(container.querySelector('[data-test="set-password-prompt"]')).toBeNull()
  })

  it('immediately passes captchaToken when Turnstile already solved before submitting', async () => {
    mocks.updateUser.mockResolvedValueOnce({
      data: { user: null },
      error: { code: 'reauthentication_needed', message: 'Reauthentication required' },
    })
    const container = await mountPrompt()
    await openAndFillForm(container)
    await completeCaptcha(container, 'pre-solved-token')

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
      captchaToken: 'pre-solved-token',
    })
    expect(mocks.resetCaptcha).toHaveBeenCalledOnce()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it.each(['error', 'unsupported'])('uses the verified email-fallback endpoint when Turnstile emits %s', async (event) => {
    const container = await mountPrompt()
    await openAndFillForm(container)
    container.querySelector<HTMLButtonElement>(`[data-test="captcha-${event}"]`)!.click()
    await nextTick()

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.captchaFallback).toHaveBeenCalledOnce())
    expect(mocks.captchaFallback).toHaveBeenCalledWith(
      'passwordless-test@example.com',
      'recover',
      `${window.location.origin}/onboarding/set_password`,
    )
    expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
    expect(container.querySelector('[data-test="set-password-prompt"]')).toBeNull()
  })

  it('clears an expired Turnstile token instead of submitting it, and resets after captcha_failed', async () => {
    const container = await mountPrompt()
    await openAndFillForm(container)
    await completeCaptcha(container, 'expired-token')
    container.querySelector<HTMLButtonElement>('[data-test="captcha-expired"]')!.click()
    await nextTick()

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.updateUser).toHaveBeenCalledOnce())
    expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled()

    // Now provide a token that the server rejects as captcha_failed; it should reset and allow retry.
    mocks.resetPasswordForEmail.mockResolvedValueOnce({
      data: null,
      error: { code: 'captcha_failed', message: 'captcha protection: request disallowed' },
    })
    await completeCaptcha(container, 'rejected-token')
    await submitForm(container)
    await vi.waitFor(() => expect(container.textContent).toContain(messages['captcha-fail']))
    expect(mocks.resetCaptcha).toHaveBeenCalledTimes(2)

    await completeCaptcha(container, 'fresh-token')
    await submitForm(container)
    await vi.waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent']))
    expect(mocks.resetPasswordForEmail).toHaveBeenLastCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
      captchaToken: 'fresh-token',
    })
  })

  it('sends resetPasswordForEmail without captchaToken when CAPTCHA is disabled', async () => {
    vi.stubEnv('VITE_CAPTCHA_KEY', '')
    const container = await mountPrompt()
    await openAndFillForm(container)
    expect(container.querySelector('[data-test="captcha"]')).toBeNull()

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.resetPasswordForEmail).toHaveBeenCalledOnce())
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith('passwordless-test@example.com', {
      redirectTo: `${window.location.origin}/onboarding/set_password`,
    })
    expect(mocks.toast.success).toHaveBeenCalledWith(messages['passwordless-setup-link-sent'])
  })

  it('allows direct updateUser password setup without waiting for CAPTCHA when current password is not required', async () => {
    mocks.updateUser.mockResolvedValueOnce({
      data: {
        user: {
          ...reactiveMain.auth,
          user_metadata: { signup_auth_method: 'password', password_set_at: '2026-12-10T21:00:00Z' },
        },
      },
      error: null,
    })
    const container = await mountPrompt()
    await openAndFillForm(container)

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith(messages['changed-password-suc']))
    expect(mocks.resetPasswordForEmail).not.toHaveBeenCalled()
    expect(mocks.captchaFallback).not.toHaveBeenCalled()
  })

  it('does not let an in-flight save from account A overwrite account B after logout and login', async () => {
    let resolveUpdate!: (value: { data: { user: Record<string, any> }, error: null }) => void
    mocks.updateUser.mockImplementationOnce(() => new Promise((resolve) => {
      resolveUpdate = resolve
    }))

    const container = await mountPrompt()
    await openAndFillForm(container)
    await submitForm(container)
    await vi.waitFor(() => expect(mocks.updateUser).toHaveBeenCalledOnce())

    // Simulate logout from account A and login as account B while A's save is still pending.
    reactiveMain.auth = null
    reactiveMain.user = null
    reactiveMain.authGeneration += 1
    await nextTick()

    const userB = {
      id: 'user-2',
      aud: 'authenticated',
      email: 'account-b@example.com',
      created_at: '2026-01-02T00:00:00Z',
      app_metadata: { provider: 'github', providers: ['github'] },
      user_metadata: {},
    }
    reactiveMain.auth = userB
    reactiveMain.user = { id: 'user-2', email: 'account-b@example.com' }
    reactiveMain.authGeneration += 1
    await nextTick()

    // Account A's stale updateUser completion arrives now.
    resolveUpdate({
      data: {
        user: {
          id: 'user-1',
          aud: 'authenticated',
          email: 'passwordless-test@example.com',
          created_at: '2026-01-01T00:00:00Z',
          app_metadata: { provider: 'email', providers: ['email'] },
          user_metadata: { signup_auth_method: 'password', password_set_at: '2026-12-10T21:00:00Z' },
        },
      },
      error: null,
    })
    await Promise.resolve()
    await nextTick()

    expect(reactiveMain.auth?.id).toBe('user-2')
    expect(reactiveMain.auth?.email).toBe('account-b@example.com')
    expect(mocks.toast.success).not.toHaveBeenCalled()
  })

  it('does not dismiss the prompt for account B when account A setup email completes after an account switch', async () => {
    vi.stubEnv('VITE_CAPTCHA_KEY', '')
    let resolveReset!: (value: { data: Record<string, never>, error: null }) => void
    mocks.resetPasswordForEmail.mockImplementationOnce(() => new Promise((resolve) => {
      resolveReset = resolve
    }))

    const container = await mountPrompt()
    await openAndFillForm(container)
    await submitForm(container)
    await vi.waitFor(() => expect(mocks.resetPasswordForEmail).toHaveBeenCalledOnce())

    reactiveMain.auth = {
      id: 'user-2',
      aud: 'authenticated',
      email: 'account-b@example.com',
      created_at: '2026-01-02T00:00:00Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { signup_auth_method: 'passwordless' },
    }
    reactiveMain.user = { id: 'user-2', email: 'account-b@example.com' }
    reactiveMain.authGeneration += 1
    await nextTick()

    resolveReset({ data: {}, error: null })
    await Promise.resolve()
    await nextTick()

    expect(isPasswordSetupPromptDismissed('user-2')).toBe(false)
    expect(isPasswordSetupPromptDismissed('user-1')).toBe(false)
    expect(mocks.toast.success).not.toHaveBeenCalled()
    expect(container.querySelector('[data-test="open-password-setup-form"]')).not.toBeNull()
  })

  it('does not overwrite account B when account switch happens while saving to browser password manager', async () => {
    let resolveStore!: () => void
    class FakePasswordCredential {
      constructor(public data: { id: string, password: string }) {}
    }
    vi.stubGlobal('PasswordCredential', FakePasswordCredential)
    vi.stubGlobal('navigator', {
      credentials: {
        store: vi.fn(() => new Promise<void>((resolve) => {
          resolveStore = resolve
        })),
      },
    })

    const updatedUserA = {
      id: 'user-1',
      aud: 'authenticated',
      email: 'passwordless-test@example.com',
      created_at: '2026-01-01T00:00:00Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { signup_auth_method: 'password', password_set_at: '2026-12-10T21:00:00Z' },
    }
    mocks.updateUser.mockResolvedValueOnce({ data: { user: updatedUserA }, error: null })

    const container = await mountPrompt()
    await openAndFillForm(container)
    await submitForm(container)
    await vi.waitFor(() => expect(resolveStore).toBeTypeOf('function'))

    // Switch to account B while browser password manager store is pending.
    reactiveMain.auth = {
      id: 'user-2',
      aud: 'authenticated',
      email: 'account-b@example.com',
      created_at: '2026-01-02T00:00:00Z',
      app_metadata: { provider: 'github', providers: ['github'] },
      user_metadata: {},
    }
    reactiveMain.user = { id: 'user-2', email: 'account-b@example.com' }
    reactiveMain.authGeneration += 1
    await nextTick()

    resolveStore()
    await Promise.resolve()
    await nextTick()

    expect(reactiveMain.auth?.id).toBe('user-2')
    expect(mocks.toast.success).not.toHaveBeenCalled()
  })

  it('derives email from main.auth instead of stale previous main.user profile', async () => {
    reactiveMain.user = { id: 'stale-user', email: 'stale-profile@example.com' }
    reactiveMain.auth = {
      id: 'user-2',
      aud: 'authenticated',
      email: 'current-auth@example.com',
      created_at: '2026-01-02T00:00:00Z',
      app_metadata: { provider: 'github', providers: ['github'] },
      user_metadata: {},
    }
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'user-2' } } }, error: null })

    const container = await mountPrompt()
    await openAndFillForm(container)
    const usernameInput = container.querySelector<HTMLInputElement>('input[name="username"]')!
    expect(usernameInput.value).toBe('current-auth@example.com')
  })

  it('does not apply save result when auth client session switched to another user in another tab', async () => {
    const updatedUserA = {
      id: 'user-1',
      aud: 'authenticated',
      email: 'passwordless-test@example.com',
      created_at: '2026-01-01T00:00:00Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { signup_auth_method: 'password', password_set_at: '2026-12-10T21:00:00Z' },
    }
    mocks.updateUser.mockResolvedValueOnce({ data: { user: updatedUserA }, error: null })
    mocks.getSession.mockResolvedValueOnce({ data: { session: { user: { id: 'user-other-tab' } } }, error: null })

    const container = await mountPrompt()
    await openAndFillForm(container)
    await submitForm(container)
    await Promise.resolve()
    await nextTick()

    expect(reactiveMain.auth?.user_metadata?.password_set_at).toBeUndefined()
    expect(mocks.toast.success).not.toHaveBeenCalled()
  })

  it('does not reset account B Turnstile or show account A error when account A email request settles after switch', async () => {
    vi.stubEnv('VITE_CAPTCHA_KEY', 'turnstile-site-key')
    let resolveEmail!: (value: { data: null, error: { code: string, message: string } }) => void
    mocks.updateUser.mockResolvedValueOnce({
      data: { user: null },
      error: { code: 'current_password_required', message: 'Current password required' },
    })
    mocks.resetPasswordForEmail.mockReturnValueOnce(new Promise((resolve) => {
      resolveEmail = resolve
    }))

    const container = await mountPrompt()
    await openAndFillForm(container)
    const captchaInput = container.querySelector<HTMLInputElement>('[data-test="captcha"]')!
    captchaInput.value = 'token-a'
    captchaInput.dispatchEvent(new Event('input'))
    await nextTick()

    await submitForm(container)
    await vi.waitFor(() => expect(mocks.resetPasswordForEmail).toHaveBeenCalledOnce())
    mocks.resetCaptcha.mockClear()

    // Switch to account B while account A's request is in flight.
    reactiveMain.auth = {
      id: 'user-2',
      aud: 'authenticated',
      email: 'account-b@example.com',
      created_at: '2026-01-02T00:00:00Z',
      app_metadata: { provider: 'github', providers: ['github'] },
      user_metadata: {},
    }
    reactiveMain.user = { id: 'user-2', email: 'account-b@example.com' }
    reactiveMain.authGeneration += 1
    await nextTick()

    // Account B opens form and solves CAPTCHA.
    await openAndFillForm(container)
    const captchaInputB = container.querySelector<HTMLInputElement>('[data-test="captcha"]')!
    captchaInputB.value = 'token-b'
    captchaInputB.dispatchEvent(new Event('input'))
    await nextTick()

    // Account A's request settles with an error.
    resolveEmail({ data: null, error: { code: 'captcha_failed', message: 'captcha failed' } })
    await Promise.resolve()
    await nextTick()

    expect(mocks.resetCaptcha).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})
