// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, ref } from 'vue'
import ChannelCreateOnboarding from '../src/components/dashboard/ChannelCreateOnboarding.vue'
import ChannelSetupOnboardingDialog from '../src/components/dashboard/ChannelSetupOnboardingDialog.vue'

const mocks = vi.hoisted(() => ({
  channelsList: vi.fn(async () => ({ data: [{ name: 'production', public: true }], error: null })),
  insert: vi.fn(),
  lookup: vi.fn(),
  permission: vi.fn(async () => true),
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'test-user' } }) }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    awaitInitialLoad: async () => undefined,
    currentOrganization: { gid: 'test-org' },
  }),
}))
vi.mock('~/services/permissions', () => ({ checkPermissions: mocks.permission }))
vi.mock('~/services/console', () => ({
  useConsole: () => {
    const query = {
      select: () => query,
      eq: () => query,
      order: () => ({
        limit: () => query,
        then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
          mocks.channelsList().then(resolve, reject),
      }),
      limit: () => query,
      maybeSingle: mocks.lookup,
      insert: mocks.insert,
    }
    return { from: () => query }
  },
}))

const apps: ReturnType<typeof createApp>[] = []
afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.innerHTML = ''
  vi.resetAllMocks()
})

function mount() {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const continued = vi.fn()
  const app = createApp(ChannelCreateOnboarding, { appId: 'com.example.channel-state', onContinue: continued })
  app.mount(container)
  apps.push(app)
  return { container, continued }
}

function element<T extends Element>(container: Element, selector: string) {
  const result = container.querySelector<T>(selector)
  if (!result)
    throw new Error(`Missing element: ${selector}`)
  return result
}

async function submit(container: Element) {
  const input = element<HTMLInputElement>(container, '[data-test="channel-create-name"]')
  input.value = 'production'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  element(container, 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await nextTick()
}

describe('channel creation lifecycle', () => {
  it('prefills production by default, requires non-empty name, preserves submitted settings during insert, and continues once', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    let finishInsert = () => {}
    mocks.insert.mockImplementation(() => new Promise((resolve) => {
      finishInsert = () => resolve({ error: null })
    }))
    const { container, continued } = mount()
    await vi.waitFor(() => expect(container.querySelector('form')).not.toBeNull())
    const input = element<HTMLInputElement>(container, '[data-test="channel-create-name"]')
    expect(input.value).toBe('production')
    expect(element<HTMLButtonElement>(container, '[data-test="channel-create-submit"]').disabled).toBe(false)

    input.value = ''
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(element<HTMLButtonElement>(container, '[data-test="channel-create-submit"]').disabled).toBe(true)

    await submit(container)
    await vi.waitFor(() => expect(mocks.insert).toHaveBeenCalledOnce())
    const checkbox = element<HTMLInputElement>(container, 'input[type="checkbox"]')
    checkbox.checked = false
    checkbox.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    await submit(container)
    expect(mocks.insert).toHaveBeenCalledOnce()
    finishInsert()
    await vi.waitFor(() => expect(container.querySelector('[data-test="channel-create-success"]')).not.toBeNull())
    expect(mocks.insert.mock.calls[0][0].allow_device_self_set).toBe(true)
    expect(container.textContent).not.toContain('disabled')
    const continueButton = element<HTMLButtonElement>(container, '[data-test="channel-create-continue"]')
    continueButton.click()
    continueButton.click()
    expect(continued).toHaveBeenCalledOnce()
  })

  it('returns to editing after a failed insert so the user can retry', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    mocks.insert.mockResolvedValueOnce({ error: new Error('test insert failure') }).mockResolvedValueOnce({ error: null })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = mount()
    await vi.waitFor(() => expect(container.querySelector('form')).not.toBeNull())
    await submit(container)
    await vi.waitFor(() => expect(container.textContent).toContain('channel-create-onboarding-submit-error'))
    expect(element<HTMLButtonElement>(container, '[data-test="channel-create-submit"]').disabled).toBe(false)
    await submit(container)
    await vi.waitFor(() => expect(container.querySelector('[data-test="channel-create-success"]')).not.toBeNull())
    expect(mocks.insert).toHaveBeenCalledTimes(2)
  })
})

describe('channel setup dialog reactivity', () => {
  it('switches from channel-create to channel-select when defaultChannels flips true after mount', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    mocks.channelsList.mockResolvedValue({ data: [{ name: 'production', public: true }], error: null })
    HTMLDialogElement.prototype.showModal = vi.fn()
    HTMLDialogElement.prototype.close = vi.fn()

    const defaultChannels = ref(false)
    const Wrapper = defineComponent({
      setup: () => ({ defaultChannels }),
      components: { ChannelSetupOnboardingDialog },
      template: '<ChannelSetupOnboardingDialog app-id="com.example.channel-state" :default-channels="defaultChannels" />',
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(Wrapper)
    app.mount(container)
    apps.push(app)

    await vi.waitFor(() => expect(document.body.querySelector('form')).not.toBeNull())
    expect(mocks.channelsList).not.toHaveBeenCalled()

    defaultChannels.value = true
    await vi.waitFor(() => expect(mocks.channelsList).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="channel-select-onboarding"]')).not.toBeNull())
    expect(document.body.querySelector('[data-test="channel-create-name"]')).toBeNull()
  })

  it('keeps ChannelCreateOnboarding mounted while submitting and shows success even if defaultChannels becomes true mid-flight', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    let finishInsert = () => {}
    mocks.insert.mockImplementation(() => new Promise((resolve) => {
      finishInsert = () => resolve({ error: null })
    }))
    mocks.channelsList.mockResolvedValue({ data: [{ name: 'production', public: true }], error: null })
    HTMLDialogElement.prototype.showModal = vi.fn()
    HTMLDialogElement.prototype.close = vi.fn()

    const defaultChannels = ref(false)
    const Wrapper = defineComponent({
      setup: () => ({ defaultChannels }),
      components: { ChannelSetupOnboardingDialog },
      template: '<ChannelSetupOnboardingDialog app-id="com.example.channel-state" :default-channels="defaultChannels" />',
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(Wrapper)
    app.mount(container)
    apps.push(app)

    await vi.waitFor(() => expect(document.body.querySelector('form')).not.toBeNull())
    await submit(document.body)
    await vi.waitFor(() => expect(mocks.insert).toHaveBeenCalledOnce())

    defaultChannels.value = true
    await nextTick()
    expect(document.body.querySelector('[data-test="channel-select-onboarding"]')).toBeNull()
    expect(document.body.querySelector('[data-test="channel-create-onboarding"]')).not.toBeNull()

    finishInsert()
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="channel-create-success"]')).not.toBeNull())
    expect(document.body.querySelector('[data-test="channel-select-onboarding"]')).toBeNull()
  })

  it('keeps ChannelCreateOnboarding mounted with retry state when a pending insert fails after defaultChannels flips true', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    let failInsert = () => {}
    mocks.insert
      .mockImplementationOnce(() => new Promise((resolve) => {
        failInsert = () => resolve({ error: new Error('mid-flight failure') })
      }))
      .mockResolvedValueOnce({ error: null })
    mocks.channelsList.mockResolvedValue({ data: [{ name: 'production', public: true }], error: null })
    HTMLDialogElement.prototype.showModal = vi.fn()
    HTMLDialogElement.prototype.close = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const defaultChannels = ref(false)
    const Wrapper = defineComponent({
      setup: () => ({ defaultChannels }),
      components: { ChannelSetupOnboardingDialog },
      template: '<ChannelSetupOnboardingDialog app-id="com.example.channel-state" :default-channels="defaultChannels" />',
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(Wrapper)
    app.mount(container)
    apps.push(app)

    await vi.waitFor(() => expect(document.body.querySelector('form')).not.toBeNull())
    await submit(document.body)
    await vi.waitFor(() => expect(mocks.insert).toHaveBeenCalledOnce())

    defaultChannels.value = true
    await nextTick()
    failInsert()
    await vi.waitFor(() => expect(document.body.textContent).toContain('channel-create-onboarding-submit-error'))
    expect(document.body.querySelector('[data-test="channel-select-onboarding"]')).toBeNull()

    await submit(document.body)
    await vi.waitFor(() => expect(document.body.querySelector('[data-test="channel-create-success"]')).not.toBeNull())
    expect(mocks.insert).toHaveBeenCalledTimes(2)
  })

  it('keeps ChannelCreateOnboarding mounted and preserves edited values when defaultChannels turns true before submit', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    mocks.channelsList.mockResolvedValue({ data: [{ name: 'production', public: true }], error: null })
    HTMLDialogElement.prototype.showModal = vi.fn()
    HTMLDialogElement.prototype.close = vi.fn()

    const defaultChannels = ref(false)
    const Wrapper = defineComponent({
      setup: () => ({ defaultChannels }),
      components: { ChannelSetupOnboardingDialog },
      template: '<ChannelSetupOnboardingDialog app-id="com.example.channel-state" :default-channels="defaultChannels" />',
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(Wrapper)
    app.mount(container)
    apps.push(app)

    await vi.waitFor(() => expect(document.body.querySelector('form')).not.toBeNull())
    const input = element<HTMLInputElement>(document.body, '[data-test="channel-create-name"]')
    input.value = 'staging'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    defaultChannels.value = true
    await nextTick()
    expect(document.body.querySelector('[data-test="channel-select-onboarding"]')).toBeNull()
    expect(element<HTMLInputElement>(document.body, '[data-test="channel-create-name"]').value).toBe('staging')
  })

  it('uses the add-channel heading when defaultChannels is true and channels lookup returns empty', async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null })
    mocks.channelsList.mockResolvedValue({ data: [], error: null })
    HTMLDialogElement.prototype.showModal = vi.fn()
    HTMLDialogElement.prototype.close = vi.fn()

    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp(ChannelSetupOnboardingDialog, {
      appId: 'com.example.channel-state',
      defaultChannels: true,
    })
    app.mount(container)
    apps.push(app)

    await vi.waitFor(() => expect(mocks.channelsList).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(document.body.querySelector('form')).not.toBeNull())
    expect(document.body.querySelector('[data-test="channel-select-onboarding"]')).toBeNull()
    const heading = element<HTMLHeadingElement>(document.body, '[data-test="setup-checklist-channel-dialog"] h2')
    expect(heading.textContent?.trim()).toBe('setup-checklist-step-add_channel')
  })
})
