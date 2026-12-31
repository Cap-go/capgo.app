// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const routeState = reactive({
  name: '/email-preferences',
  path: '/email-preferences',
  params: {} as Record<string, string>,
  query: {} as Record<string, string>,
})

const orgState = reactive<{
  organizations: Array<{ gid: string, name: string, role: string, subscription_start?: string }>
  currentOrganization: { gid: string, subscription_start?: string } | null
}>({
  organizations: [
    { gid: 'org-1', name: 'Org One', role: 'org_admin', subscription_start: '2026-01-01T00:00:00.000Z' },
    { gid: 'org-2', name: 'Org Two', role: 'org_admin', subscription_start: '2026-01-01T00:00:00.000Z' },
  ],
  currentOrganization: { gid: 'org-1', subscription_start: '2026-01-01T00:00:00.000Z' },
})

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok-1' } }, error: null })),
  invokeCapgoApi: vi.fn(),
  sendEvent: vi.fn(() => Promise.resolve()),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  fetchAllRows: vi.fn(),
  captchaKey: 'turnstile-site-key',
}))

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  RouterLink: defineComponent({
    name: 'RouterLink',
    props: { to: { type: [String, Object], required: true } },
    setup(_props, { slots }) {
      return () => h('a', {}, slots.default?.())
    },
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    info: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    from: mocks.from,
    rpc: mocks.rpc,
    auth: {
      getSession: mocks.getSession,
    },
  }),
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
}))

vi.mock('~/services/runtimeConfig', () => ({
  getRuntimeConfig: () => ({ captchaKey: mocks.captchaKey }),
}))

vi.mock('~/services/tracking', () => ({
  sendEvent: mocks.sendEvent,
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => orgState,
  getRbacRoleI18nKey: (role: string) => role,
}))

vi.mock('~/services/buildCharts', async () => {
  const actual = await vi.importActual<typeof import('../src/services/buildCharts')>('../src/services/buildCharts')
  return {
    ...actual,
    fetchAllRows: mocks.fetchAllRows,
  }
})

vi.mock('~/components/dashboard/BuildStatsCard.vue', () => ({
  default: defineComponent({ name: 'BuildStatsCard', setup: () => () => h('div', { 'data-stub': 'build-stats' }) }),
}))

vi.mock('~/components/dashboard/BuildTimeCard.vue', () => ({
  default: defineComponent({ name: 'BuildTimeCard', setup: () => () => h('div', { 'data-stub': 'build-time' }) }),
}))

vi.mock('~/components/VueTurnstile.vue', () => ({
  default: defineComponent({
    name: 'VueTurnstile',
    props: { modelValue: { type: String, default: '' } },
    emits: ['update:modelValue'],
    setup(_props, { emit, expose }) {
      expose({ reset: vi.fn() })
      return () => h('button', {
        'type': 'button',
        'data-stub': 'turnstile',
        'onClick': () => emit('update:modelValue', 'captcha-tok-1'),
      })
    },
  }),
}))

vi.mock('~/components/Toggle.vue', () => ({
  default: defineComponent({
    name: 'Toggle',
    props: { value: { type: Boolean, default: false } },
    emits: ['update:value'],
    setup(props, { emit }) {
      return () => h('input', {
        type: 'checkbox',
        checked: props.value,
        onChange: (event: Event) => emit('update:value', (event.target as HTMLInputElement).checked),
      })
    },
  }),
}))

vi.mock('~/components/PageHeader.vue', () => ({
  default: defineComponent({
    name: 'PageHeader',
    props: { title: { type: String, default: '' } },
    setup(props, { slots }) {
      return () => h('header', {}, [h('h1', props.title), slots.badges?.(), slots.actions?.()])
    },
  }),
}))

vi.mock('~/components/RefreshButton.vue', () => ({
  default: defineComponent({
    name: 'RefreshButton',
    props: { loading: Boolean, disabled: Boolean },
    emits: ['click'],
    setup(props, { emit }) {
      return () => h('button', { type: 'button', disabled: props.disabled, onClick: () => emit('click') }, 'Refresh')
    },
  }),
}))

vi.mock('~/components/Spinner.vue', () => ({
  default: defineComponent({
    name: 'Spinner',
    setup: () => () => h('span', { 'data-test': 'spinner' }, 'loading'),
  }),
}))

vi.mock('~/components/dashboard/PeriodDaySelector.vue', () => ({
  default: defineComponent({
    name: 'PeriodDaySelector',
    setup: () => () => h('div', { 'data-stub': 'period-selector' }),
  }),
}))

vi.mock('~/components/dashboard/BuildChartControls.vue', () => ({
  default: defineComponent({
    name: 'BuildChartControls',
    setup: () => () => h('div', { 'data-stub': 'build-controls' }),
  }),
}))

const { useDialogV2Store } = await import('../src/stores/dialogv2')
const InviteTeammateModal = (await import('../src/components/dashboard/InviteTeammateModal.vue')).default
const ChannelPermissionOverridesPanel = (await import('../src/components/permissions/ChannelPermissionOverridesPanel.vue')).default
const SsoRoleMappingDialog = (await import('../src/components/organizations/SsoRoleMappingDialog.vue')).default
const OrgNotificationStatsPanel = (await import('../src/components/dashboard/OrgNotificationStatsPanel.vue')).default
const OrgNativeBuildStatsPanel = (await import('../src/components/dashboard/OrgNativeBuildStatsPanel.vue')).default
const BuildLiveProgress = (await import('../src/components/dashboard/BuildLiveProgress.vue')).default
const EmailPreferencesPage = (await import('../src/pages/email-preferences.vue')).default

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const mountedApps: Array<{ app: App<Element>, container: HTMLElement }> = []

function mountWithPlugins(component: any, props: Record<string, unknown> = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const teleportTarget = document.createElement('div')
  teleportTarget.id = 'dialog-v2-content'
  document.body.appendChild(teleportTarget)
  const pinia = createPinia()
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: messages, fr: { 'sso-role-mapping-app-access': 'Accès aux applications' } },
  })
  const app = createApp(component, props)
  app.use(pinia)
  app.use(i18n)
  const vm = app.mount(container) as any
  mountedApps.push({ app, container })
  return { app, vm, container, pinia, teleportTarget, i18n }
}

async function flushUi() {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  routeState.query = {}
  mocks.captchaKey = 'turnstile-site-key'
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'tok-1' } }, error: null })
})

afterEach(() => {
  while (mountedApps.length > 0) {
    const entry = mountedApps.pop()!
    entry.app.unmount()
    entry.container.remove()
  }
  document.querySelectorAll('#dialog-v2-content').forEach(el => el.remove())
})

describe('product rules round 8 frontend regressions', () => {
  it('dialogv2 does not clobber a replacement dialog opened inside an async button handler', async () => {
    const { pinia } = mountWithPlugins(defineComponent({ setup: () => () => h('div') }))
    const dialogStore = useDialogV2Store(pinia)

    dialogStore.openDialog({
      id: 'step-1',
      buttons: [
        {
          id: 'next',
          text: 'Next',
          preventClose: true,
          handler: async () => {
            dialogStore.openDialog({
              id: 'step-2',
              buttons: [{ id: 'send', text: 'Send', disabled: true }],
            })
          },
        },
      ],
    })

    const nextBtn = dialogStore.dialogOptions.buttons![0]
    await dialogStore.closeDialog(nextBtn)

    expect(dialogStore.showDialog).toBe(true)
    expect(dialogStore.dialogOptions.id).toBe('step-2')
    expect(dialogStore.dialogOptions.buttons?.[0]?.disabled).toBe(true)
    expect(dialogStore.pendingDialogAction).toBe(false)
  })

  it('InviteTeammateModal ignores stale RPC completion after dialog dismiss and reports thrown errors', async () => {
    const rpcDeferred = createDeferred<{ data: string | null, error: unknown }>()
    mocks.rpc.mockReturnValueOnce(rpcDeferred.promise)

    const { vm, pinia } = mountWithPlugins(InviteTeammateModal, { organizationId: 'org-1' })
    const dialogStore = useDialogV2Store(pinia)

    vm.openDialog()
    await flushUi()

    const emailInput = document.querySelector('#invite-email') as HTMLInputElement
    emailInput.value = 'teammate@example.com'
    emailInput.dispatchEvent(new Event('input'))
    await flushUi()

    const nextBtn = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    const submitPromise = dialogStore.closeDialog(nextBtn)
    await flushUi()

    // Dismiss dialog while RPC is still in flight
    await dialogStore.closeDialog()
    await flushUi()

    // Stale NO_EMAIL arrives after dismiss: must NOT re-open Step 2
    rpcDeferred.resolve({ data: 'NO_EMAIL', error: null })
    await submitPromise
    await flushUi()

    expect(dialogStore.showDialog).toBe(false)

    // Reopen and verify thrown RPC error triggers error toast and restores button
    mocks.rpc.mockRejectedValueOnce(new Error('network down'))
    vm.openDialog()
    await flushUi()
    const emailInput2 = document.querySelector('#invite-email') as HTMLInputElement
    emailInput2.value = 'teammate2@example.com'
    emailInput2.dispatchEvent(new Event('input'))
    await flushUi()

    const nextBtn2 = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    await dialogStore.closeDialog(nextBtn2)
    await flushUi()

    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-inviting-user'])
    const restoredBtn = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    expect(restoredBtn?.disabled).toBe(false)

    // Succeeding on one invite must clear isInviting so reopening for a second invite still sends
    mocks.rpc
      .mockResolvedValueOnce({ data: 'OK', error: null })
      .mockResolvedValueOnce({ data: 'OK', error: null })
    const nextBtn3 = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    await dialogStore.closeDialog(nextBtn3)
    await flushUi()
    expect(dialogStore.showDialog).toBe(false)

    vm.openDialog()
    await flushUi()
    const emailInput3 = document.querySelector('#invite-email') as HTMLInputElement
    emailInput3.value = 'teammate3@example.com'
    emailInput3.dispatchEvent(new Event('input'))
    await flushUi()
    const nextBtn4 = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    await dialogStore.closeDialog(nextBtn4)
    await flushUi()

    expect(mocks.rpc).toHaveBeenLastCalledWith('invite_user_to_org_rbac', {
      email: 'teammate3@example.com',
      org_id: 'org-1',
      role_name: 'org_admin',
    })
  })

  it('InviteTeammateModal keeps Send disabled after failed Step 2 submit and reconciles OK invites after dismissal', async () => {
    const onSuccess = vi.fn()
    const currentOrgId = ref('org-1')
    const modalRef = ref<any>(null)
    const Host = defineComponent({
      setup: () => () => h(InviteTeammateModal, {
        ref: modalRef,
        organizationId: currentOrgId.value,
        onSuccess,
      }),
    })

    const { pinia } = mountWithPlugins(Host)
    const dialogStore = useDialogV2Store(pinia)

    // 1) Step 2 failed submit clears CAPTCHA token and must keep Send disabled even after closeDialog cleanup
    mocks.rpc.mockResolvedValueOnce({ data: 'NO_EMAIL', error: null })
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: null, error: new Error('server failed') })

    modalRef.value.openDialog()
    await flushUi()

    const emailInput = document.querySelector('#invite-email') as HTMLInputElement
    emailInput.value = 'newuser@example.com'
    emailInput.dispatchEvent(new Event('input'))
    await flushUi()

    const nextBtn = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    await dialogStore.closeDialog(nextBtn)
    await flushUi()

    const firstNameInput = document.querySelector('#invite-first-name') as HTMLInputElement
    const lastNameInput = document.querySelector('#invite-last-name') as HTMLInputElement
    firstNameInput.value = 'Jane'
    firstNameInput.dispatchEvent(new Event('input'))
    lastNameInput.value = 'Doe'
    lastNameInput.dispatchEvent(new Event('input'))
    const turnstileBtn = document.querySelector('[data-stub="turnstile"]') as HTMLButtonElement
    turnstileBtn.click()
    await flushUi()

    const sendBtn = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-full-send')
    expect(sendBtn?.disabled).toBe(false)

    await dialogStore.closeDialog(sendBtn)
    const sendBtnAfterError = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-full-send')
    expect(sendBtnAfterError?.disabled).toBe(true)
    await flushUi()
    expect(dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-full-send')?.disabled).toBe(true)

    // 2) Dismissing while Step 1 RPC is in flight still reconciles an OK completion with the parent for the same org
    await dialogStore.closeDialog()
    await flushUi()

    const okRpcDeferred = createDeferred<{ data: string | null, error: unknown }>()
    mocks.rpc.mockReturnValueOnce(okRpcDeferred.promise)

    modalRef.value.openDialog()
    await flushUi()
    const emailInput2 = document.querySelector('#invite-email') as HTMLInputElement
    emailInput2.value = 'late-ok@example.com'
    emailInput2.dispatchEvent(new Event('input'))
    await flushUi()

    const nextBtn2 = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    const submitPromise = dialogStore.closeDialog(nextBtn2)
    await flushUi()

    await dialogStore.closeDialog()
    await flushUi()

    okRpcDeferred.resolve({ data: 'OK', error: null })
    await submitPromise
    await flushUi()

    expect(dialogStore.showDialog).toBe(false)
    expect(onSuccess).toHaveBeenCalledWith({
      email: 'late-ok@example.com',
      firstName: '',
      lastName: '',
    })
    expect(mocks.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ org_id: 'org-1' }))

    // 3) Switching org before late OK completes does not emit into the new org's list
    onSuccess.mockClear()
    const orgSwitchRpcDeferred = createDeferred<{ data: string | null, error: unknown }>()
    mocks.rpc.mockReturnValueOnce(orgSwitchRpcDeferred.promise)

    modalRef.value.openDialog()
    await flushUi()
    const emailInput3 = document.querySelector('#invite-email') as HTMLInputElement
    emailInput3.value = 'other-org@example.com'
    emailInput3.dispatchEvent(new Event('input'))
    await flushUi()

    const nextBtn3 = dialogStore.dialogOptions.buttons?.find(btn => btn.id === 'invite-email-next')
    const submitPromise2 = dialogStore.closeDialog(nextBtn3)
    await flushUi()
    await dialogStore.closeDialog()
    currentOrgId.value = 'org-2'
    await flushUi()

    orgSwitchRpcDeferred.resolve({ data: 'OK', error: null })
    await submitPromise2
    await flushUi()

    expect(onSuccess).not.toHaveBeenCalled()
    expect(mocks.sendEvent).toHaveBeenLastCalledWith(expect.objectContaining({ org_id: 'org-1' }))
  })

  it('ChannelPermissionOverridesPanel shows retryable error instead of empty state and isolates concurrent rollback per key', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'channels') {
        return {
          select: () => ({
            eq: () => ({
              order: () => Promise.resolve({ data: null, error: new Error('db unavailable') }),
            }),
          }),
        }
      }
      throw new Error(`unexpected table ${table}`)
    })

    const { container } = mountWithPlugins(ChannelPermissionOverridesPanel, {
      appId: 'com.example.app',
      principalType: 'user',
      principalId: 'user-1',
      principalName: 'Alex',
      roleName: 'app_reader',
    })
    await flushUi()

    expect(container.querySelector('[data-test="channel-permissions-error"]')).not.toBeNull()
    expect(container.querySelector('[data-test="channel-permissions-empty"]')).toBeNull()

    // Now return 2 channels and verify per-key rollback does not clobber a concurrent successful save
    const saveADeferred = createDeferred<{ error: unknown }>()
    const saveBDeferred = createDeferred<{ error: unknown }>()
    mocks.from.mockImplementation((table: string) => {
      if (table === 'channels') {
        return {
          select: () => ({
            eq: () => ({
              order: () => Promise.resolve({
                data: [
                  { id: 1, name: 'Production' },
                  { id: 2, name: 'Staging' },
                ],
                error: null,
              }),
            }),
          }),
        }
      }
      if (table === 'channel_permission_overrides') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                in: () => Promise.resolve({ data: [], error: null }),
              }),
            }),
          }),
          upsert: (payload: { channel_id: number }) => payload.channel_id === 1 ? saveADeferred.promise : saveBDeferred.promise,
        }
      }
      throw new Error(`unexpected table ${table}`)
    })

    const retryBtn = container.querySelector('[data-test="channel-permissions-retry"]') as HTMLButtonElement
    retryBtn.click()
    await flushUi()

    const select1 = container.querySelector('#channel-perm-1-channel\\.read') as unknown as HTMLSelectElement
    const select2 = container.querySelector('#channel-perm-2-channel\\.read') as unknown as HTMLSelectElement
    select1.value = 'allow'
    select1.dispatchEvent(new Event('change'))
    select2.value = 'allow'
    select2.dispatchEvent(new Event('change'))
    await flushUi()

    // Save B succeeds first, then Save A fails
    saveBDeferred.resolve({ error: null })
    await flushUi()
    saveADeferred.resolve({ error: new Error('save failed') })
    await flushUi()

    expect(select1.value).toBe('default')
    expect(select2.value).toBe('allow')
  })

  it.each([
    { case: 'keeps showing a deny the database did not remove', roleName: 'app_reader', stored: true, choice: 'default', deleted: [], reread: [{ id: 7 }], canRead: true, shown: 'deny', failed: true },
    { case: 'keeps showing a deny when the caller can no longer read overrides', roleName: 'app_reader', stored: true, choice: 'default', deleted: [], reread: [], canRead: false, shown: 'deny', failed: true },
    { case: 'keeps showing a deny when the read access check fails', roleName: 'app_reader', stored: true, choice: 'default', deleted: [], reread: [], canRead: null, shown: 'deny', failed: true },
    { case: 'shows the default when another admin already removed the deny', roleName: 'app_reader', stored: true, choice: 'default', deleted: [], reread: [], canRead: true, shown: 'default', failed: false },
    { case: 'shows the default once the deny is removed', roleName: 'app_reader', stored: true, choice: 'default', deleted: [{ id: 7 }], reread: null, canRead: null, shown: 'default', failed: false },
    { case: 'accepts a choice equal to the role default when no override is stored', roleName: 'org_admin', stored: false, choice: 'allow', deleted: [], reread: null, canRead: null, shown: 'default', failed: false },
  ])('ChannelPermissionOverridesPanel $case', async ({ roleName, stored, choice, deleted, reread, canRead, shown, failed }) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const remove = vi.fn()
    const rereadFilters: Array<[string, unknown]> = []
    mocks.rpc.mockReset()
    mocks.rpc.mockResolvedValue({ data: canRead, error: canRead === null ? new Error('rpc unavailable') : null })
    mocks.from.mockImplementation((table: string) => {
      if (table === 'channels') {
        return { select: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [{ id: 1, name: 'Production' }], error: null }) }) }) }
      }
      if (table === 'channel_permission_overrides') {
        const overrides = stored ? [{ channel_id: 1, permission_key: 'channel.read', is_allowed: false }] : []
        return {
          select: (columns: string) => {
            if (columns !== 'id')
              return { eq: () => ({ eq: () => ({ in: () => Promise.resolve({ data: overrides, error: null }) }) }) }
            const result = Object.assign(Promise.resolve({ data: reread, error: null }), {
              eq: (column: string, value: unknown) => {
                rereadFilters.push([column, value])
                return result
              },
            })
            return result
          },
          // Like the console client, a delete returns rows only when select() asks for them.
          delete: () => {
            remove()
            const result = Object.assign(Promise.resolve({ data: null, error: null }), {
              eq: () => result,
              select: () => Promise.resolve({ data: deleted, error: null }),
            })
            return result
          },
        }
      }
      throw new Error(`unexpected table ${table}`)
    })

    const { container } = mountWithPlugins(ChannelPermissionOverridesPanel, {
      appId: 'com.example.app',
      principalType: 'user',
      principalId: 'user-1',
      principalName: 'Alex',
      roleName,
    })
    await flushUi()

    const select = container.querySelector('#channel-perm-1-channel\\.read') as unknown as HTMLSelectElement
    expect(select.value).toBe(stored ? 'deny' : 'default')
    mocks.toastError.mockClear()
    select.value = choice
    select.dispatchEvent(new Event('change'))
    // The select stays disabled until the save settles, including its rollback.
    await flushUi()
    await vi.waitFor(() => expect(select.disabled).toBe(false))
    await flushUi()

    expect(remove).toHaveBeenCalledOnce()
    expect(select.value).toBe(shown)
    expect(mocks.toastError.mock.calls).toEqual(failed ? [[messages['error-saving-channel-permissions']]] : [])
    expect(rereadFilters).toEqual(reread
      ? [['principal_type', 'user'], ['principal_id', 'user-1'], ['channel_id', 1], ['permission_key', 'channel.read']]
      : [])
    // An empty read counts as absent only with the permission that makes overrides readable.
    expect(mocks.rpc.mock.calls).toEqual(reread?.length === 0
      ? [['rbac_check_permission', { p_permission_key: 'app.update_user_roles', p_app_id: 'com.example.app' }]]
      : [])
  })

  it('keeps SSO app options and saved roles in sync as rules and assignments move', async () => {
    const readName = vi.fn(() => null)
    const targets = ['a', 'b', 'c'].map(id => ({
      id,
      get name() {
        return readName()
      },
      app_id: `com.example.${id}`,
    }))
    mocks.from.mockImplementation(table => ({
      select: () => ({ eq: () => ({ order: async () => ({ data: table === 'apps' ? targets : [] }) }) }),
    }))
    const { vm, pinia, i18n, teleportTarget } = mountWithPlugins(SsoRoleMappingDialog, { orgId: 'org-1' })
    const rule = { attribute: 'groups', value: 'team', org_role: 'org_member', group_id: null }
    const reader = { app_id: 'a', role: 'app_reader' }
    const mapping = {
      default_role: null,
      rules: [
        { ...rule, value: 'other', apps: [{ ...reader, app_id: 'c' }] },
        { ...rule, apps: [reader, { ...reader }] },
      ],
    }
    const selects = (key: 'sso-role-mapping-app' | 'sso-role-mapping-app-role') =>
      Array.from(teleportTarget.querySelectorAll('select')).filter(select => select.getAttribute('aria-label') === messages[key])
    const buttons = (key: 'sso-role-mapping-remove-rule' | 'sso-role-mapping-remove-app') =>
      Array.from(teleportTarget.querySelectorAll('button')).filter(button => button.getAttribute('aria-label') === messages[key])
    const apps = () => selects('sso-role-mapping-app')
    const disabled = () => apps().map(select => Array.from(select.options).filter(option => option.disabled).map(option => option.value))
    const change = async (select: HTMLSelectElement, value: string) => {
      select.value = value
      select.dispatchEvent(new Event('change'))
      await nextTick()
    }

    vm.open({ id: 'provider', domain: 'example.com', role_mapping: mapping })
    await nextTick()
    expect(teleportTarget.textContent).toContain(messages.loading)
    await flushUi()
    expect(apps().map(select => select.value)).toEqual(['c', 'a', 'a'])
    expect(disabled()).toEqual([[], [], []])
    buttons('sso-role-mapping-remove-rule')[0]!.click()
    await nextTick()
    expect(apps().map(select => select.value)).toEqual(['a', 'a'])
    await change(apps()[0]!, 'c')
    expect(disabled()).toEqual([['a'], ['c']])
    await change(selects('sso-role-mapping-app-role')[0]!, 'app_admin')
    buttons('sso-role-mapping-remove-app')[1]!.click()
    await nextTick()
    expect(disabled()).toEqual([[]])
    Array.from(teleportTarget.querySelectorAll('button')).find(button => button.textContent?.includes(messages['sso-role-mapping-add-app']))!.click()
    await nextTick()
    expect(apps().map(select => select.value)).toEqual(['c', 'a'])
    expect(disabled()).toEqual([['a'], ['c']])

    const input = Array.from(teleportTarget.querySelectorAll('input')).find(field => field.id === 'sso-rule-value-0')!
    expect(readName).toHaveBeenCalled()
    readName.mockClear()
    input.value = ' edited '
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(disabled()).toEqual([['a'], ['c']])
    expect(readName).not.toHaveBeenCalled()
    i18n.global.locale.value = 'fr'
    await nextTick()
    expect(teleportTarget.textContent).toContain('Accès aux applications')

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'))
    try {
      const dialog = useDialogV2Store(pinia)
      await dialog.closeDialog(dialog.dialogOptions.buttons?.find(button => button.role === 'primary'))
      expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
        role_mapping: {
          default_role: null,
          rules: [{ ...rule, value: 'edited', apps: [{ app_id: 'c', role: 'app_admin' }, { app_id: 'a', role: 'app_developer' }] }],
        },
      })
      expect(mapping.rules[1]!.apps).toEqual([{ app_id: 'a', role: 'app_reader' }, { app_id: 'a', role: 'app_reader' }])
    }
    finally {
      fetchSpy.mockRestore()
    }
  })

  it('SsoRoleMappingDialog shows retryable target load error and rejects half-filled rules instead of silently dropping them', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    try {
      mocks.from.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            order: () => Promise.resolve({ data: null, error: new Error('query failed') }),
          }),
        }),
      }))

      const { vm, pinia } = mountWithPlugins(SsoRoleMappingDialog, { orgId: 'org-1' })
      const dialogStore = useDialogV2Store(pinia)

      vm.open({ id: 'prov-1', domain: 'example.com', role_mapping: null })
      await flushUi()

      expect(mocks.toastError).toHaveBeenCalledWith(messages['error-loading-data'])
      expect(document.querySelector('[data-test="sso-role-mapping-targets-retry"]')).not.toBeNull()

      // Edit attribute to a non-default attribute with empty value and attempt save
      const attrInput = document.querySelector('#sso-rule-attribute-0') as HTMLInputElement
      attrInput.value = 'department'
      attrInput.dispatchEvent(new Event('input'))
      await flushUi()

      const saveBtn = dialogStore.dialogOptions.buttons?.find(btn => btn.role === 'primary')
      await dialogStore.closeDialog(saveBtn)
      await flushUi()

      expect(mocks.toastError).toHaveBeenCalledWith(messages['sso-error-updating'])
      expect(dialogStore.showDialog).toBe(true)
      expect(fetchSpy).not.toHaveBeenCalled()

      // Reset attribute back to default 'groups', but change org_role to 'org_admin' with empty value:
      // must still be rejected as an edited half-filled rule rather than treated as untouched placeholder.
      mocks.toastError.mockClear()
      attrInput.value = 'groups'
      attrInput.dispatchEvent(new Event('input'))
      const roleSelect = document.querySelector('#sso-rule-org-role-0') as unknown as HTMLSelectElement
      roleSelect.value = 'org_admin'
      roleSelect.dispatchEvent(new Event('change'))
      await flushUi()

      const saveBtn2 = dialogStore.dialogOptions.buttons?.find(btn => btn.role === 'primary')
      await dialogStore.closeDialog(saveBtn2)
      await flushUi()

      expect(mocks.toastError).toHaveBeenCalledWith(messages['sso-error-updating'])
      expect(dialogStore.showDialog).toBe(true)
      expect(fetchSpy).not.toHaveBeenCalled()

      // Clearing both attribute and value while org_role was edited must also be rejected (not dropped).
      mocks.toastError.mockClear()
      attrInput.value = ''
      attrInput.dispatchEvent(new Event('input'))
      await flushUi()

      const saveBtn3 = dialogStore.dialogOptions.buttons?.find(btn => btn.role === 'primary')
      await dialogStore.closeDialog(saveBtn3)
      await flushUi()

      expect(mocks.toastError).toHaveBeenCalledWith(messages['sso-error-updating'])
      expect(dialogStore.showDialog).toBe(true)
      expect(fetchSpy).not.toHaveBeenCalled()

      // Untouched initial placeholder alongside a valid second rule is dropped cleanly on save.
      vm.open({ id: 'prov-1', domain: 'example.com', role_mapping: null })
      await flushUi()

      const addRuleBtn = Array.from(document.querySelectorAll('button')).find(btn => btn.textContent?.includes(messages['sso-role-mapping-add-rule'])) as HTMLButtonElement
      addRuleBtn.click()
      await flushUi()

      const secondAttr = document.querySelector('#sso-rule-attribute-1') as HTMLInputElement
      const secondVal = document.querySelector('#sso-rule-value-1') as HTMLInputElement
      secondAttr.value = 'department'
      secondAttr.dispatchEvent(new Event('input'))
      secondVal.value = 'engineering'
      secondVal.dispatchEvent(new Event('input'))
      await flushUi()

      const saveBtn4 = dialogStore.dialogOptions.buttons?.find(btn => btn.role === 'primary')
      await dialogStore.closeDialog(saveBtn4)
      await flushUi()

      expect(fetchSpy).toHaveBeenCalledTimes(1)
      const body = JSON.parse((fetchSpy.mock.calls[0]?.[1] as RequestInit).body as string) as { role_mapping: { rules: Array<{ attribute: string, value: string }> } }
      expect(body.role_mapping.rules).toEqual([
        expect.objectContaining({ attribute: 'department', value: 'engineering' }),
      ])
      expect(dialogStore.showDialog).toBe(false)
    }
    finally {
      fetchSpy.mockRestore()
    }
  })

  it('OrgNotificationStatsPanel clears previous org stats on org switch instead of leaking old numbers', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const org2Deferred = createDeferred<Response>()

    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{ event: 'sent', count: 999 }],
        overview: { apps: 2, campaigns: 5, configured_providers: 1, total_events: 999 },
      }), { status: 200 }))
      .mockReturnValueOnce(org2Deferred.promise)

    const currentOrg = ref('org-1')
    const Host = defineComponent({
      setup: () => () => h(OrgNotificationStatsPanel, { orgId: currentOrg.value }),
    })

    const { container } = mountWithPlugins(Host)
    await flushUi()
    expect(container.textContent).toContain('999')

    currentOrg.value = 'org-2'
    await flushUi()

    expect(container.querySelector('[data-test="spinner"]')).not.toBeNull()
    expect(container.textContent).not.toContain('999')

    org2Deferred.resolve(new Response(JSON.stringify({
      data: [{ event: 'sent', count: 12 }],
      overview: { apps: 1, campaigns: 1, configured_providers: 1, total_events: 12 },
    }), { status: 200 }))
    await flushUi()
    expect(container.textContent).toContain('12')

    fetchSpy.mockRestore()
  })

  it('OrgNativeBuildStatsPanel shows dash placeholders on error instead of fake zero KPIs', async () => {
    mocks.fetchAllRows.mockRejectedValueOnce(new Error('timeout'))

    const { container } = mountWithPlugins(OrgNativeBuildStatsPanel, { orgId: 'org-1', apps: [] })
    await flushUi()

    const totalKpi = container.querySelector('[data-testid="native-build-kpi-total"]')
    expect(totalKpi?.textContent).toContain('-')
    expect(totalKpi?.textContent).not.toContain('0')
  })

  it('BuildLiveProgress guards concurrent stream connects and settles output lookup failures', async () => {
    mocks.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.reject(new Error('network blip')),
        }),
      }),
    })

    const { container } = mountWithPlugins(BuildLiveProgress, {
      appId: 'com.example.app',
      buildId: 'build-1',
      platform: 'ios',
    })
    await flushUi()

    expect(container.querySelector('[data-test="build-live-stale"]')).not.toBeNull()
  })

  it('email-preferences rejects malformed dotted domains and clears stale error on email edit', async () => {
    routeState.query = { uuid: '00000000-0000-4000-8000-000000000999' }
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: null, error: new Error('lookup failed') })

    const { container } = mountWithPlugins(EmailPreferencesPage)
    await flushUi()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(messages['email-preferences-load-failed'])

    const emailInput = container.querySelector('#email-preferences-email') as HTMLInputElement
    emailInput.value = 'user@.example.com'
    emailInput.dispatchEvent(new Event('input'))
    await flushUi()

    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(emailInput.getAttribute('aria-invalid')).toBe('true')

    emailInput.value = 'user@example.com'
    emailInput.dispatchEvent(new Event('input'))
    await flushUi()

    expect(emailInput.getAttribute('aria-invalid')).toBe('false')
  })

  it('email-preferences rejects nonempty malformed email even when UUID is present and allows UUID-only save when email is empty', async () => {
    mocks.captchaKey = ''
    routeState.query = { uuid: '00000000-0000-4000-8000-000000000999' }
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({ data: { status: 'ok', email: 'alice@example.com' }, error: null })
      .mockResolvedValueOnce({ data: { status: 'ok' }, error: null })

    const { container } = mountWithPlugins(EmailPreferencesPage)
    await flushUi()

    const emailInput = container.querySelector('#email-preferences-email') as HTMLInputElement
    const form = container.querySelector('form') as HTMLFormElement
    const submitButton = container.querySelector('button[type="submit"]') as HTMLButtonElement

    // Edit resolved email to a malformed address: must block submit and never fall back to UUID
    emailInput.value = 'bob@example.'
    emailInput.dispatchEvent(new Event('input'))
    await flushUi()

    expect(submitButton.disabled).toBe(true)
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushUi()

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(messages['email-preferences-invalid-email'])
    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)

    // Clear email completely: UUID-only save remains allowed
    emailInput.value = ''
    emailInput.dispatchEvent(new Event('input'))
    await flushUi()

    expect(submitButton.disabled).toBe(false)
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushUi()

    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(2)
    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith('private/email_preferences', expect.objectContaining({
      body: expect.objectContaining({
        email: undefined,
        uuid: '00000000-0000-4000-8000-000000000999',
      }),
    }))
  })

  it('email-preferences resolves Bento broadcast link with dashed uuid in email and bento_uuid params and saves', async () => {
    mocks.captchaKey = ''
    const visitorUuid = '11111111-1111-4111-8111-111111111111'
    routeState.query = {
      email: visitorUuid,
      utm_source: 'bento',
      utm_medium: 'email',
      utm_campaign: 'broadcast',
      bento_uuid: visitorUuid,
    }
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({ data: { status: 'ok', email: 'user@example.com' }, error: null })
      .mockResolvedValueOnce({ data: { status: 'ok' }, error: null })

    const { container } = mountWithPlugins(EmailPreferencesPage)
    await flushUi()

    expect(mocks.invokeCapgoApi).toHaveBeenNthCalledWith(
      1,
      `private/email_preferences?uuid=${encodeURIComponent(visitorUuid)}`,
      { allowAnonymous: true, method: 'GET' },
    )

    const emailInput = container.querySelector('#email-preferences-email') as HTMLInputElement
    expect(emailInput.value).toBe('user@example.com')

    const form = container.querySelector('form') as HTMLFormElement
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushUi()

    expect(mocks.invokeCapgoApi).toHaveBeenNthCalledWith(
      2,
      'private/email_preferences',
      expect.objectContaining({
        allowAnonymous: true,
        body: expect.objectContaining({
          email: 'user@example.com',
          uuid: visitorUuid,
        }),
      }),
    )
    expect(container.querySelector('[role="status"]')?.textContent).toContain(messages['email-preferences-saved'])
  })
})
