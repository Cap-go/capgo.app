// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import BuilderIntroduction from '../src/components/dashboard/BuilderIntroduction.vue'

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  update: vi.fn(),
  getAppByAppId: vi.fn(),
  fetchOrganizations: vi.fn(),
  push: vi.fn(),
  toastError: vi.fn(),
  pushEvent: vi.fn(),
}))
vi.mock('../src/services/capgoApi', () => ({ invokeCapgoApi: mocks.api }))
vi.mock('../src/services/console', () => ({ getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }) }))
vi.mock('../src/services/posthog', () => ({ pushEvent: mocks.pushEvent }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('../src/stores/organization', () => ({ useOrganizationStore: () => ({
  updateAppOnboarding: mocks.update,
  getAppByAppId: mocks.getAppByAppId,
  fetchOrganizations: mocks.fetchOrganizations,
}) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('../src/components/dashboard/BuilderPresentationModal.vue', () => ({ default: defineComponent({
  emits: ['start'],
  setup: (_props, { emit }) => () => h('button', { onClick: () => emit('start') }, 'Start'),
}) }))

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getAppByAppId.mockReturnValue({ app_id: 'com.example.builder' })
  mocks.fetchOrganizations.mockResolvedValue(undefined)
})

it('activates the inline checklist without navigating away from Builds', async () => {
  const onboarding = { setup: { todo_list_version: 4, paths: ['builder'], selected_path: 'builder' } }
  mocks.api.mockResolvedValue({ data: { onboarding }, error: null })
  const started = vi.fn()
  const host = document.createElement('div')
  const app = createApp(BuilderIntroduction, { appId: 'com.example.builder', onStarted: started })
  app.mount(host)
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledExactlyOnceWith('com.example.builder', onboarding))
  expect(started).toHaveBeenCalledExactlyOnceWith(onboarding)
  expect(mocks.fetchOrganizations).not.toHaveBeenCalled()
  expect(mocks.push).not.toHaveBeenCalled()
  app.unmount()
})

it('emits started and refreshes org catalog when the app is not yet indexed in the store', async () => {
  mocks.getAppByAppId.mockReturnValue(undefined)
  const onboarding = { setup: { todo_list_version: 4, builder_todo_list_version: '1', paths: ['builder'], selected_path: 'builder' } }
  mocks.api.mockResolvedValue({ data: { onboarding }, error: null })
  const started = vi.fn()
  const host = document.createElement('div')
  const app = createApp(BuilderIntroduction, { appId: 'com.example.builder', onStarted: started })
  app.mount(host)
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(started).toHaveBeenCalledExactlyOnceWith(onboarding))
  expect(mocks.fetchOrganizations).toHaveBeenCalledOnce()
  app.unmount()
})

it('surfaces a toast, inline alert, and failure event when Builder activation fails', async () => {
  mocks.api.mockResolvedValue({ data: null, error: new Error('Forbidden') })
  const host = document.createElement('div')
  const app = createApp(BuilderIntroduction, { appId: 'com.example.builder' })
  app.mount(host)
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent?.trim()).toBe('builder-intro-start-error'))
  expect(mocks.toastError).toHaveBeenCalledWith('builder-intro-start-error')
  expect(mocks.pushEvent).toHaveBeenCalledWith('builder_intro_start_failed', 'https://api.capgo.app', { app_id: 'com.example.builder' })
  app.unmount()
})

it('retains a successful activation after leaving the page without navigating back', async () => {
  let resolveRequest!: (value: unknown) => void
  mocks.api.mockImplementation(() => new Promise(resolve => resolveRequest = resolve))
  const host = document.createElement('div')
  const app = createApp(BuilderIntroduction, { appId: 'com.example.builder' })
  app.mount(host)
  host.querySelector('button')!.click()
  expect(mocks.api).toHaveBeenCalledExactlyOnceWith('app/com.example.builder/onboarding/builder', { method: 'POST' })
  app.unmount()
  const onboarding = { setup: { todo_list_version: 4, selected_path: 'builder' } }
  resolveRequest({ data: { onboarding }, error: null })
  await nextTick()
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('com.example.builder', onboarding)
  expect(mocks.push).not.toHaveBeenCalled()
})
