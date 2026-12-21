// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import RegisterPage from '../src/pages/register.vue'

const mocks = vi.hoisted(() => ({
  router: {
    push: vi.fn(),
  },
  auth: {
    getSettings: vi.fn(),
    setSession: vi.fn(),
    signInWithOAuth: vi.fn(),
  },
  openSupport: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRouter: () => mocks.router,
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    auth: mocks.auth,
  }),
}))
vi.mock('~/services/support', () => ({ openSupport: mocks.openSupport }))
vi.mock('~/components/VueTurnstile.vue', () => ({
  default: defineComponent({
    setup: () => () => h('div'),
  }),
}))

const apps: App[] = []

async function mountRegister() {
  const app = createApp(RegisterPage)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('RouterLink', defineComponent({ setup: (_, { slots }) => () => h('a', slots.default?.()) }))
  app.component('Spinner', { render: () => h('div') })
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

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('VITE_CAPTCHA_KEY', '')
})

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.replaceChildren()
  vi.unstubAllEnvs()
})

describe('GitHub OAuth button availability', () => {
  it('keeps the GitHub button hidden while /settings is pending and shows it once enabled', async () => {
    let resolveSettings!: (value: { data: { external: { email: boolean, github: boolean } }, error: null }) => void
    mocks.auth.getSettings.mockReturnValueOnce(new Promise((resolve) => {
      resolveSettings = resolve
    }))

    const container = await mountRegister()
    expect(container.querySelector('[data-test="register-github"]')).toBeNull()

    resolveSettings({ data: { external: { email: true, github: true } }, error: null })
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="register-github"]')).not.toBeNull()
    })
  })

  it('hides the GitHub button when GoTrue /settings reports external.github = false', async () => {
    mocks.auth.getSettings.mockResolvedValueOnce({
      data: { external: { email: true, github: false } },
      error: null,
    })

    const container = await mountRegister()
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="register-github"]')).toBeNull()
    })
  })

  it('keeps the GitHub button visible when GoTrue /settings reports external.github = true', async () => {
    mocks.auth.getSettings.mockResolvedValueOnce({
      data: { external: { email: true, github: true } },
      error: null,
    })

    const container = await mountRegister()
    await vi.waitFor(() => expect(mocks.auth.getSettings).toHaveBeenCalledOnce())
    await nextTick()
    expect(container.querySelector('[data-test="register-github"]')).not.toBeNull()
  })

  it('keeps the GitHub button visible when /settings fails to load', async () => {
    mocks.auth.getSettings.mockResolvedValueOnce({
      data: null,
      error: { message: 'Network error' },
    })

    const container = await mountRegister()
    await vi.waitFor(() => expect(mocks.auth.getSettings).toHaveBeenCalledOnce())
    await nextTick()
    expect(container.querySelector('[data-test="register-github"]')).not.toBeNull()
  })
})
