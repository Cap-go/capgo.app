// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import BuildSigningCredentials from '../src/components/dashboard/BuildSigningCredentials.vue'

const mocks = vi.hoisted(() => ({
  invokeCapgoApi: vi.fn(),
  checkPermissions: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastDismiss: vi.fn(),
}))

const dialogState = reactive({
  showDialog: false,
  dialogOptions: null as null | {
    id?: string
    title?: string
    description?: string
    size?: string
    buttons?: Array<{ id?: string, text: string, role?: string, handler?: () => Promise<boolean> | boolean }>
  },
  openDialog(options: NonNullable<typeof dialogState.dialogOptions>) {
    this.dialogOptions = options
    this.showDialog = true
  },
  async closeDialog(button?: { handler?: () => Promise<boolean> | boolean }) {
    if (button?.handler) {
      const shouldClose = await button.handler()
      if (!shouldClose)
        return
    }
    this.showDialog = false
  },
  onDialogDismiss() {
    return Promise.resolve()
  },
})

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))
vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
    dismiss: mocks.toastDismiss,
  },
}))
vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: (...args: unknown[]) => mocks.invokeCapgoApi(...args),
}))
vi.mock('~/services/permissions', () => ({
  checkPermissions: (...args: unknown[]) => mocks.checkPermissions(...args),
}))
vi.mock('~/services/date', () => ({
  formatDate: (value: string) => value,
}))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => dialogState,
}))

const DataTableStub = defineComponent({
  name: 'DataTable',
  props: {
    showAdd: Boolean,
    addButtonTestId: String,
    emptyDescription: String,
  },
  emits: ['add', 'reload', 'reset', 'update:search', 'update:currentPage'],
  setup(props, { emit }) {
    return () => h('div', { 'data-test': 'data-table-stub' }, [
      h('p', props.emptyDescription),
      props.showAdd
        ? h('button', {
            'type': 'button',
            'data-test': props.addButtonTestId ?? 'add',
            'onClick': () => emit('add'),
          }, 'Add')
        : null,
    ])
  },
})

const I18nTStub = defineComponent({
  name: 'I18nT',
  props: {
    keypath: { type: String, required: true },
    tag: { type: String, default: 'span' },
  },
  setup(props, { slots }) {
    return () => h(props.tag, { 'data-i18n-keypath': props.keypath }, [
      props.keypath,
      ...Object.values(slots).flatMap(slot => slot ? slot() : []),
    ])
  },
})

let app: ReturnType<typeof createApp> | undefined
let rootEl: HTMLDivElement | undefined
let dialogTargetEl: HTMLDivElement | undefined

async function mountComponent() {
  rootEl = document.createElement('div')
  dialogTargetEl = document.createElement('div')
  dialogTargetEl.id = 'dialog-v2-content'
  document.body.appendChild(rootEl)
  document.body.appendChild(dialogTargetEl)

  app = createApp(BuildSigningCredentials, { appId: 'com.example.demo' })
  app.component('DataTable', DataTableStub)
  app.component('I18nT', I18nTStub)
  app.mount(rootEl)
  await nextTick()
  await Promise.resolve()
  await nextTick()
  return { rootEl, dialogTargetEl }
}

async function openAddModal(container: HTMLElement) {
  const addButton = container.querySelector<HTMLButtonElement>('[data-test="signing-add"]')
  expect(addButton).not.toBeNull()
  addButton!.click()
  await nextTick()
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  dialogState.showDialog = false
  dialogState.dialogOptions = null
  mocks.checkPermissions.mockResolvedValue(true)
  mocks.invokeCapgoApi.mockResolvedValue({
    data: {
      platforms: [
        { platform: 'ios', configured: false },
        { platform: 'android', configured: false },
      ],
    },
    error: null,
  })
})

afterEach(() => {
  app?.unmount()
  app = undefined
  rootEl?.remove()
  rootEl = undefined
  dialogTargetEl?.remove()
  dialogTargetEl = undefined
})

describe('BuildSigningCredentials UI guidance and form layout', () => {
  it('renders the credential methods and developer account guide with external links', async () => {
    const { rootEl: container } = await mountComponent()
    const guide = container.querySelector('[data-test="signing-credentials-guide"]')
    expect(guide).not.toBeNull()
    expect(guide!.textContent).toContain('npx @capgo/cli build request --platform ios --ios-distribution unsigned --install')
    expect(guide!.textContent).toContain('signing-guide-title')
    expect(guide!.textContent).toContain('signing-guide-stored-title')
    expect(guide!.textContent).toContain('signing-guide-env-title')
    expect(guide!.textContent).toContain('signing-guide-accounts-title')
    expect(guide!.textContent).toContain('npx @capgo/cli build credentials push')
    expect(guide!.textContent).toContain('npx @capgo/cli build request')
    expect(guide!.textContent).toContain('npx @capgo/cli build init')
    expect(guide!.textContent).toContain('BUILD_CERTIFICATE_BASE64')

    const generatorLink = guide!.querySelector<HTMLAnchorElement>('[data-test="signing-cert-generator-link"]')
    expect(generatorLink?.href).toBe('https://capgo.app/tools/ios-certificate-generator/')
    expect(generatorLink?.target).toBe('_blank')
    expect(generatorLink?.rel).toContain('noopener')

    const docsLink = guide!.querySelector<HTMLAnchorElement>('[data-test="signing-docs-link"]')
    expect(docsLink?.href).toBe('https://capgo.app/docs/cli/cloud-build/credentials/')
  })

  it('shows App Store Connect API key first on iOS and keeps manual signing files collapsed with certificate generator link', async () => {
    const { rootEl: container, dialogTargetEl: modal } = await mountComponent()
    await openAddModal(container)

    expect(dialogState.dialogOptions?.size).toBe('xl')
    const notice = modal.querySelector('[data-test="signing-ios-notice"]')
    expect(notice?.textContent).toContain('signing-ios-account-note')
    expect(notice?.textContent).toContain('capgo_setup_ios_signing')
    expect(notice?.textContent).toContain('npx @capgo/cli build request --platform ios --ios-distribution unsigned --install')

    const ascSection = modal.querySelector('[data-test="signing-ios-asc-section"]')
    expect(ascSection?.querySelector('input[name="APPLE_KEY_ID"]')).not.toBeNull()
    expect(ascSection?.querySelector('input[name="APPLE_ISSUER_ID"]')).not.toBeNull()
    expect(ascSection?.querySelector('input[name="APPLE_KEY_CONTENT"]')).not.toBeNull()

    const manualSection = modal.querySelector<HTMLDetailsElement>('[data-test="signing-ios-manual-section"]')
    expect(manualSection).not.toBeNull()
    expect(manualSection!.open).toBe(false)
    expect(manualSection!.querySelector('input[name="BUILD_CERTIFICATE_BASE64"]')).not.toBeNull()
    expect(manualSection!.querySelector('input[name="P12_PASSWORD"]')).not.toBeNull()
    expect(manualSection!.querySelector('input[name="profile"]')).not.toBeNull()
    expect(manualSection!.querySelector('input[name="profileBundleId"]')).not.toBeNull()
    expect(manualSection!.querySelector('input[name="profileName"]')).not.toBeNull()
    expect(manualSection!.querySelector('input[name="APP_STORE_CONNECT_TEAM_ID"]')).not.toBeNull()

    const modalGenLink = manualSection!.querySelector<HTMLAnchorElement>('[data-test="signing-modal-cert-generator-link"]')
    expect(modalGenLink?.href).toBe('https://capgo.app/tools/ios-certificate-generator/')
  })

  it('saves only App Store Connect API key fields without requiring manual .p12 or provisioning profile', async () => {
    const { rootEl: container, dialogTargetEl: modal } = await mountComponent()
    await openAddModal(container)

    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: {
        platform: 'ios',
        updated_at: '2026-12-08T00:00:00.000Z',
        summary: {
          platform: 'ios',
          keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID'],
          missing: ['BUILD_CERTIFICATE_BASE64'],
        },
      },
      error: null,
    })

    modal.querySelector<HTMLInputElement>('input[name="APPLE_KEY_ID"]')!.value = 'KEY1234567'
    modal.querySelector<HTMLInputElement>('input[name="APPLE_ISSUER_ID"]')!.value = 'issuer-uuid-123'

    const saveButton = dialogState.dialogOptions?.buttons?.find(button => button.id === 'signing-save')
    expect(saveButton).toBeDefined()
    await dialogState.closeDialog(saveButton)
    await nextTick()

    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith('build/credentials/session', {
      method: 'PUT',
      retries: 0,
      body: {
        app_id: 'com.example.demo',
        platform: 'ios',
        mode: 'merge',
        credentials: {
          APPLE_KEY_ID: 'KEY1234567',
          APPLE_ISSUER_ID: 'issuer-uuid-123',
        },
      },
    })
    expect(dialogState.showDialog).toBe(false)
  })

  it('auto-expands the manual iOS section when an incomplete provisioning profile is submitted', async () => {
    const { rootEl: container, dialogTargetEl: modal } = await mountComponent()
    await openAddModal(container)

    modal.querySelector<HTMLInputElement>('input[name="profileBundleId"]')!.value = 'com.example.demo'

    const saveButton = dialogState.dialogOptions?.buttons?.find(button => button.id === 'signing-save')
    await dialogState.closeDialog(saveButton)
    await nextTick()

    expect(dialogState.showDialog).toBe(true)
    expect(modal.querySelector<HTMLDetailsElement>('[data-test="signing-ios-manual-section"]')?.open).toBe(true)
    expect(modal.querySelector('output[role="alert"]')?.textContent?.trim()).toBe('signing-profile-required')
  })

  it('switches to Android with the no-Play-account note and grouped keystore / Play upload sections', async () => {
    const { rootEl: container, dialogTargetEl: modal } = await mountComponent()
    await openAddModal(container)

    const select = modal.querySelector('select') as HTMLSelectElement
    expect(select).not.toBeNull()
    select.value = 'android'
    select.dispatchEvent(new Event('change'))
    await nextTick()

    const androidNotice = modal.querySelector('[data-test="signing-android-notice"]')
    expect(androidNotice?.textContent).toContain('signing-android-account-note')
    expect(androidNotice?.textContent).toContain('capgo_setup_android_signing')
    expect(androidNotice?.textContent).not.toContain('npx @capgo/cli build request --platform ios --ios-distribution unsigned --install')

    const keystoreSection = modal.querySelector('[data-test="signing-android-keystore-section"]')
    expect(keystoreSection?.querySelector('input[name="ANDROID_KEYSTORE_FILE"]')).not.toBeNull()
    expect(keystoreSection?.querySelector('input[name="KEYSTORE_KEY_ALIAS"]')).not.toBeNull()
    expect(keystoreSection?.querySelector('input[name="KEYSTORE_KEY_PASSWORD"]')).not.toBeNull()
    expect(keystoreSection?.querySelector('input[name="KEYSTORE_STORE_PASSWORD"]')).not.toBeNull()

    const playSection = modal.querySelector('[data-test="signing-android-play-section"]')
    expect(playSection?.querySelector('input[name="PLAY_CONFIG_JSON"]')).not.toBeNull()
  })

  it('keeps all new signing i18n keys present in en.json and en.context.json', () => {
    const en = JSON.parse(readFileSync(resolve(process.cwd(), 'messages/en.json'), 'utf8')) as Record<string, string>
    const enContext = JSON.parse(readFileSync(resolve(process.cwd(), 'messages/en.context.json'), 'utf8')) as Record<string, string>

    const keys = [
      'signing-credentials-description',
      'signing-empty-state',
      'signing-keystore-password-hint',
      'signing-recommended-badge',
      'signing-optional-badge',
      'signing-optional-with-mcp-badge',
      'signing-ios-account-note',
      'signing-ios-asc-title',
      'signing-ios-asc-hint',
      'signing-ios-manual-title',
      'signing-ios-manual-subtitle',
      'signing-ios-manual-hint',
      'signing-ios-cert-generator-link',
      'signing-android-account-note',
      'signing-android-keystore-title',
      'signing-android-play-title',
      'signing-android-play-hint',
      'signing-guide-title',
      'signing-guide-stored-title',
      'signing-guide-stored-body',
      'signing-guide-env-title',
      'signing-guide-env-body',
      'signing-guide-accounts-title',
      'signing-guide-accounts-body',
      'signing-guide-docs-link',
    ]

    for (const key of keys) {
      expect(en[key], `missing en.json key: ${key}`).toBeTruthy()
      expect(enContext[key], `missing en.context.json key: ${key}`).toBeTruthy()
    }
  })
})
