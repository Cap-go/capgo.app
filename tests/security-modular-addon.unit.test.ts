// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { resetPricingModularExposureSession } from '../src/composables/usePricingModularExperiment.ts'
import SecurityPage from '../src/pages/settings/organization/Security.vue'

const mocks = vi.hoisted(() => ({
  checkPermissions: vi.fn(async () => true),
  checkPermissionsWithStatus: vi.fn(async () => 'allowed'),
  dedupFetchOrganizations: vi.fn(async () => {}),
  fetchOrganizations: vi.fn(async () => {}),
  loadOrgSettings: vi.fn(),
  getCurrentPlanNameOrg: vi.fn(async () => 'Maker'),
  openSupport: vi.fn(),
  pushEvent: vi.fn(),
  routerPush: vi.fn(),
  sendEventWithStatus: vi.fn<() => Promise<'delivered' | 'denied' | 'failed'>>(async () => 'delivered'),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}))

const currentOrganization = ref<{
  gid: string
  password_policy_config?: null
  require_apikey_expiration?: boolean
  max_apikey_expiration_days?: number | null
} | null>({
  gid: 'org-security-1',
  password_policy_config: null,
  require_apikey_expiration: false,
  max_apikey_expiration_days: null,
})

const mainStore: { auth?: { id: string }, user?: { id: string } } = {}
const routeState = reactive({ query: {} as Record<string, string | undefined> })

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({
    push: mocks.routerPush,
    resolve: (to: unknown) => ({ href: typeof to === 'string' ? to : '/settings/organization/plans' }),
  }),
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (!params)
        return key
      return `${key}:${JSON.stringify(params)}`
    },
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}))

vi.mock('~/components/organizations/SsoConfiguration.vue', () => ({
  default: defineComponent({ setup: () => () => h('div') }),
}))

vi.mock('~/components/PageHeader.vue', () => ({
  default: defineComponent({ setup: () => () => h('div') }),
}))

vi.mock('~/components/RbacPermissionOnlyModal.vue', () => ({
  default: defineComponent({
    props: { title: String, permission: String },
    emits: ['close'],
    setup: (props, { emit }) => () => h('button', {
      'data-test': 'billing-access-modal',
      'data-permission': props.permission,
      'onClick': () => emit('close'),
    }, props.title),
  }),
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: vi.fn(async () => ({ error: null })),
}))

vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  getCurrentPlanNameOrg: mocks.getCurrentPlanNameOrg,
  useConsole: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: mocks.loadOrgSettings,
        }),
      }),
    }),
    rpc: async () => ({ data: [], error: null }),
    auth: {
      mfa: {
        listFactors: async () => ({ data: { all: [] }, error: null }),
      },
    },
  }),
}))

vi.mock('~/services/consoleClient', () => ({
  FunctionsHttpError: class FunctionsHttpError extends Error {},
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
  checkPermissionsWithStatus: mocks.checkPermissionsWithStatus,
}))

vi.mock('~/services/posthog', () => ({
  pushEvent: mocks.pushEvent,
}))

vi.mock('~/services/storage', () => ({
  createSignedImageUrl: vi.fn(async () => null),
  getImmediateImageUrl: vi.fn(() => ''),
}))

vi.mock('~/services/support', () => ({
  openSupport: mocks.openSupport,
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => mainStore,
}))

vi.mock('~/services/tracking', () => ({
  sendEventWithStatus: mocks.sendEventWithStatus,
}))

vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    showDialog: false,
    dialogOptions: null,
    openDialog: vi.fn(),
    closeDialog: vi.fn(),
    onDialogDismiss: vi.fn(async () => true),
  }),
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({ NavTitle: '' }),
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization,
    dedupFetchOrganizations: mocks.dedupFetchOrganizations,
    fetchOrganizations: mocks.fetchOrganizations,
    checkPasswordPolicyImpact: vi.fn(async () => null),
  }),
}))

let mounted: App | undefined
let root: HTMLDivElement | undefined

async function flushUi() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountSecurityPage() {
  root = document.createElement('div')
  document.body.appendChild(root)
  mounted = createApp(SecurityPage)
  mounted.component('Spinner', defineComponent({
    name: 'Spinner',
    setup: () => () => h('span', { 'data-test': 'spinner' }),
  }))
  mounted.mount(root)
  return root
}

beforeEach(() => {
  mainStore.auth = { id: 'user-1' }
  mainStore.user = { id: 'user-1' }
  vi.clearAllMocks()
  mocks.checkPermissions.mockResolvedValue(true)
  mocks.checkPermissionsWithStatus.mockResolvedValue('allowed')
  mocks.loadOrgSettings.mockResolvedValue({
    data: {
      enforcing_2fa: false,
      enforce_hashed_api_keys: false,
      enforce_encrypted_bundles: false,
      required_encryption_key: null,
    },
    error: null,
  })
  mocks.getCurrentPlanNameOrg.mockResolvedValue('Maker')
  mocks.sendEventWithStatus.mockResolvedValue('delivered')
  currentOrganization.value = {
    gid: 'org-security-1',
    password_policy_config: null,
    require_apikey_expiration: false,
    max_apikey_expiration_days: null,
  }
  for (const key of Object.keys(routeState.query))
    delete routeState.query[key]
  delete (globalThis as Record<string, unknown>).posthog
  globalThis.sessionStorage?.clear?.()
  resetPricingModularExposureSession()
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  root?.remove()
  root = undefined
  delete (globalThis as Record<string, unknown>).posthog
})

describe('Security.vue modular SSO add-on experiment', () => {
  it('watches the reactive variant to record exposure on control -> modular_addons and gates confirmation on real delivery', async () => {
    let flagValue: string | undefined = 'control'
    const listeners: Array<() => void> = []
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => flagValue),
      onFeatureFlags: vi.fn((cb: () => void) => {
        listeners.push(cb)
        return () => {}
      }),
    }
    mocks.sendEventWithStatus.mockResolvedValueOnce('failed').mockResolvedValueOnce('delivered')

    const host = mountSecurityPage()
    await flushUi()

    // Initial control exposure recorded; SSO modular add-on box hidden in control.
    expect(mocks.pushEvent).toHaveBeenCalledTimes(1)
    expect(mocks.pushEvent).toHaveBeenNthCalledWith(1, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-security-1',
      current_plan: 'Maker',
      variant: 'control',
      surface: 'security_sso_gate',
    })
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).toBeNull()

    // PostHog asynchronously flips from control -> modular_addons while flagsReady remains true.
    flagValue = 'modular_addons'
    for (const cb of listeners)
      cb()
    await flushUi()

    expect(mocks.pushEvent).toHaveBeenCalledTimes(2)
    expect(mocks.pushEvent).toHaveBeenNthCalledWith(2, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-security-1',
      current_plan: 'Maker',
      variant: 'modular_addons',
      surface: 'security_sso_gate',
    })
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).not.toBeNull()

    // First attempt fails delivery -> must NOT show confirmation; must toast the error and keep retry + support.
    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()

    const offer = () => host.querySelector('[data-test="security-sso-modular-addon"]')!
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).toBeNull()
    // The toast is the only feedback: no alert box repeats its message.
    expect(offer().querySelector('[role="alert"], [role="status"]')).toBeNull()
    expect(offer().textContent).not.toContain('modular-addons-request-error-toast')
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('modular-addons-request-error-toast', expect.objectContaining({
      action: expect.objectContaining({ label: 'retry' }),
    }))

    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-support"]')!.click()
    expect(mocks.openSupport).toHaveBeenCalledTimes(1)

    // Retry succeeds -> confirms cleanly.
    const retry = host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!
    expect(retry.textContent).toContain('retry')
    retry.click()
    await flushUi()

    expect(host.querySelector('[data-test="security-sso-modular-addon-cta"]')).toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).not.toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-support"]')?.textContent).toContain('modular-addons-chat-support')
    expect(offer().textContent).not.toContain('modular-addons-request-toast')
    expect(mocks.toastSuccess).toHaveBeenCalledWith('modular-addons-request-toast', expect.objectContaining({
      description: expect.stringContaining('$99'),
      action: expect.objectContaining({ label: 'modular-addons-chat-support' }),
    }))
    expect(mocks.sendEventWithStatus).toHaveBeenLastCalledWith({
      channel: 'billing',
      event: 'pricing_addon_enable_requested',
      org_id: 'org-security-1',
      tracking_version: 2,
      client_event_id: expect.any(String),
      timestamp: expect.any(Number),
      nonPersonTags: {
        addons: ['sso_rbac'],
        addon_count: 1,
        raw_monthly_usd: 99,
        final_monthly_usd: 99,
        bundle_applied: null,
        billing_interval: 'month',
        current_plan: 'Maker',
        surface: 'security_sso_gate',
        variant: 'modular_addons',
        variant_source: 'flag',
      },
    }, { accountId: 'user-1' })
  })

  it('renders the SSO add-on for ?pricing_exp=modular_addons without recording exposure and tags enable requests as override', async () => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'control'),
      onFeatureFlags: vi.fn(),
    }
    routeState.query.pricing_exp = 'modular_addons'
    const host = mountSecurityPage()
    await flushUi()

    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).not.toBeNull()
    expect(mocks.pushEvent).not.toHaveBeenCalled()

    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()

    expect(mocks.sendEventWithStatus).toHaveBeenLastCalledWith(expect.objectContaining({
      event: 'pricing_addon_enable_requested',
      nonPersonTags: expect.objectContaining({
        variant: 'modular_addons',
        variant_source: 'override',
      }),
    }), { accountId: 'user-1' })
  })

  it.each(['rejects', 'resolves with another plan'])('ignores an older plan lookup of the same organization that %s after the newer one', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    routeState.query.pricing_exp = 'modular_addons'
    const orgA = `org-generation-a-${outcome}`
    const lookups: Array<{ orgId: string, resolve: (plan: string) => void, reject: (error: Error) => void }> = []
    mocks.getCurrentPlanNameOrg.mockImplementation(((orgId: string) => new Promise<string>((resolve, reject) => {
      lookups.push({ orgId, resolve, reject })
    })) as never)
    currentOrganization.value = { gid: orgA }
    const host = mountSecurityPage()
    await flushUi()
    const older = lookups.filter(lookup => lookup.orgId === orgA)
    currentOrganization.value = { gid: 'org-generation-b' }
    await flushUi()
    currentOrganization.value = { gid: orgA }
    await flushUi()
    const newer = lookups.filter(lookup => lookup.orgId === orgA).slice(older.length)
    expect(older.length).toBeGreaterThan(0)
    expect(newer.length).toBeGreaterThan(0)
    const offer = () => host.querySelector('[data-test="security-sso-modular-addon"]')

    newer.forEach(lookup => lookup.resolve('Maker'))
    await flushUi()
    expect(offer()).not.toBeNull()

    older.forEach(lookup => outcome === 'rejects' ? lookup.reject(new Error('late failure')) : lookup.resolve('Enterprise'))
    await flushUi()
    expect(offer()).not.toBeNull()
    vi.mocked(console.error).mockRestore()
  })

  it('shows who can manage billing instead of sending the request when org.update_billing is denied', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    mocks.checkPermissionsWithStatus.mockResolvedValue('denied')
    const host = mountSecurityPage()
    await flushUi()

    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()

    expect(mocks.checkPermissionsWithStatus).toHaveBeenCalledWith('org.update_billing', { orgId: 'org-security-1' })
    expect(mocks.sendEventWithStatus).not.toHaveBeenCalled()
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-support"]')).toBeNull()
    const modal = host.querySelector<HTMLButtonElement>('[data-test="billing-access-modal"]')!
    expect(modal.dataset.permission).toBe('org.update_billing')

    modal.click()
    await flushUi()
    expect(host.querySelector('[data-test="billing-access-modal"]')).toBeNull()
  })

  it('shows who can manage billing when the endpoint denies the request, keeping support for an earlier unconfirmed one', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    const host = mountSecurityPage()
    await flushUi()
    const click = async (name: string) => {
      host.querySelector<HTMLButtonElement>(`[data-test="${name}"]`)!.click()
      await flushUi()
    }
    mocks.sendEventWithStatus.mockResolvedValueOnce('denied')
    await click('security-sso-modular-addon-cta')
    expect(host.querySelector('[data-test="billing-access-modal"]')).not.toBeNull()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(host.querySelector('[data-test="security-sso-modular-addon-support"]')).toBeNull()
    await click('billing-access-modal')

    mocks.sendEventWithStatus.mockResolvedValueOnce('failed').mockResolvedValueOnce('denied')
    await click('security-sso-modular-addon-cta')
    await click('security-sso-modular-addon-cta')
    expect(host.querySelector('[data-test="billing-access-modal"]')).not.toBeNull()
    expect(mocks.toastError).toHaveBeenCalledOnce()
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-support"]')).not.toBeNull()
  })

  it.each([
    ['control', 'sso-enterprise-upgrade-description', 'modular-addons-security-sso-description'],
    ['modular_addons', 'modular-addons-security-sso-description', 'sso-enterprise-upgrade-description'],
  ])('describes the SSO options of the %s variant and keeps the Enterprise upgrade', async (variant, shown, hidden) => {
    routeState.query.pricing_exp = variant
    const host = mountSecurityPage()
    await flushUi()

    expect(host.textContent).toContain(shown)
    expect(host.textContent).not.toContain(hidden)
    expect(host.textContent).toContain('sso-upgrade-to-enterprise')
  })

  it.each([
    ['Enterprise', []],
    ['Team', [['org-switch-b-Team', 'Team']]],
  ])('waits for the selected organization plan (%s) when a superseded load finishes first', async (planB, expected) => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn(),
    }
    const orgA = `org-switch-a-${planB}`
    const orgB = `org-switch-b-${planB}`
    const answers: Record<string, (plan: string) => void> = {}
    mocks.getCurrentPlanNameOrg.mockImplementation(((orgId: string) => new Promise<string>((resolve) => {
      answers[orgId] = resolve
    })) as never)
    const exposures = () => mocks.pushEvent.mock.calls
      .filter(([event]) => event === 'pricing_modular_exp_exposed')
      .map(([, , props]) => [props.org_id, props.current_plan])

    currentOrganization.value = { gid: orgA }
    const host = mountSecurityPage()
    await flushUi()
    currentOrganization.value = { gid: orgB }
    await flushUi()

    answers[orgA]('Maker')
    await flushUi()
    expect(exposures()).toEqual([])
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).toBeNull()

    answers[orgB](planB)
    await flushUi()
    expect(exposures()).toEqual(expected)
    if (planB === 'Enterprise')
      expect(host.querySelector('[data-test="security-sso-modular-addon"]')).toBeNull()
    else
      expect(host.querySelector('[data-test="security-sso-modular-addon"]')).not.toBeNull()
  })

  it('hides the SSO add-on offer and skips exposure when the plan lookup fails', async () => {
    // A real assignment: ?pricing_exp never records exposures.
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn(),
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.getCurrentPlanNameOrg.mockRejectedValue(new Error('plan lookup failed'))
    currentOrganization.value = { gid: 'org-plan-lookup-failed' }

    const host = mountSecurityPage()
    await flushUi()

    expect(host.querySelector('[data-test="spinner"]')).toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-cta"]')).toBeNull()
    expect(mocks.pushEvent).not.toHaveBeenCalled()
    expect(mocks.sendEventWithStatus).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it.each([
    ['Solo', 'Solo'],
    ['', 'none'],
    [null, 'none'],
  ])('renders the SSO add-on offer when a valid non-Enterprise plan (%s) loads successfully', async (resolvedPlan, expectedPlan) => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn(),
    }
    mocks.getCurrentPlanNameOrg.mockResolvedValue(resolvedPlan as never)
    const orgId = `org-valid-plan-${expectedPlan}-${String(resolvedPlan)}`
    currentOrganization.value = { gid: orgId }

    const host = mountSecurityPage()
    await flushUi()

    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).not.toBeNull()
    expect(mocks.pushEvent).toHaveBeenCalledWith('pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: orgId,
      current_plan: expectedPlan,
      variant: 'modular_addons',
      surface: 'security_sso_gate',
    })
  })

  it.each([
    ['hides the SSO add-on offer when the plan lookup fails too', false],
    ['keeps the SSO add-on offer when the plan still loads', true],
  ])('%s during a same-organization refresh whose settings query fails', async (_label, planLoads) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    routeState.query.pricing_exp = 'modular_addons'
    const host = mountSecurityPage()
    await flushUi()
    const offer = () => host.querySelector('[data-test="security-sso-modular-addon"]')
    expect(offer()).not.toBeNull()

    mocks.loadOrgSettings.mockResolvedValue({ data: null, error: new Error('settings query failed') })
    if (!planLoads)
      mocks.getCurrentPlanNameOrg.mockRejectedValue(new Error('plan lookup failed'))
    const loads = mocks.getCurrentPlanNameOrg.mock.calls.length
    currentOrganization.value = { ...currentOrganization.value!, require_apikey_expiration: true }
    await flushUi()

    expect(mocks.getCurrentPlanNameOrg.mock.calls.length).toBeGreaterThan(loads)
    expect(host.querySelector('[data-test="spinner"]')).toBeNull()
    expect(offer() !== null).toBe(planLoads)
    consoleError.mockRestore()
  })

  it('hides the SSO add-on offer while switching orgs and if the new org plan lookup fails', async () => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn(),
    }
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const orgA = 'org-switch-loaded-a'
    const orgB = 'org-switch-pending-b'
    let rejectOrgB!: (error: Error) => void
    mocks.getCurrentPlanNameOrg.mockImplementation(((orgId: string) => {
      if (orgId === orgA)
        return Promise.resolve('Maker')
      return new Promise<string>((_resolve, reject) => {
        rejectOrgB = reject
      })
    }) as never)

    currentOrganization.value = { gid: orgA }
    const host = mountSecurityPage()
    await flushUi()
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).not.toBeNull()

    currentOrganization.value = { gid: orgB }
    await flushUi()
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).toBeNull()

    rejectOrgB(new Error('network error'))
    await flushUi()
    expect(host.querySelector('[data-test="spinner"]')).toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon"]')).toBeNull()
    expect(mocks.pushEvent).toHaveBeenCalledTimes(1)
    expect(mocks.pushEvent).toHaveBeenCalledWith('pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: orgA,
      current_plan: 'Maker',
      variant: 'modular_addons',
      surface: 'security_sso_gate',
    })
    consoleError.mockRestore()
  })

  it('resends from the error toast only while that failure is on screen, for the same organization', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    mocks.sendEventWithStatus.mockResolvedValue('failed')
    const host = mountSecurityPage()
    await flushUi()
    const click = async () => {
      host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
      await flushUi()
    }
    const retryFromToast = async () => {
      (mocks.toastError.mock.lastCall as [string, { action: { onClick: () => void } }])[1].action.onClick()
      await flushUi()
    }
    await click()
    await retryFromToast()
    expect(mocks.sendEventWithStatus).toHaveBeenCalledTimes(2)

    mocks.sendEventWithStatus.mockResolvedValue('delivered')
    await click()
    await retryFromToast()
    expect(mocks.sendEventWithStatus).toHaveBeenCalledTimes(3)

    currentOrganization.value = { gid: 'org-security-2' }
    await flushUi()
    await retryFromToast()
    expect(mocks.sendEventWithStatus).toHaveBeenCalledTimes(3)
  })

  it('keeps support when billing access is denied after returning to the page with an unconfirmed request', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    mocks.sendEventWithStatus.mockResolvedValueOnce('failed').mockResolvedValueOnce('denied')
    mountSecurityPage()
    await flushUi()
    root!.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    mounted!.unmount()
    root!.remove()

    const host = mountSecurityPage()
    await flushUi()
    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    expect(host.querySelector('[data-test="billing-access-modal"]')).not.toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-support"]')).not.toBeNull()
  })

  it('does not resend from the error toast after leaving the page', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    mocks.sendEventWithStatus.mockResolvedValue('failed')
    const host = mountSecurityPage()
    await flushUi()
    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    const [, options] = mocks.toastError.mock.lastCall as [string, { action: { onClick: () => void } }]
    mounted!.unmount()
    mounted = undefined

    options.action.onClick()
    await flushUi()
    expect(mocks.sendEventWithStatus).toHaveBeenCalledOnce()
  })

  it.each([true, false])('reports nothing when the add-on request completes after leaving the page (delivered: %s)', async (delivered) => {
    routeState.query.pricing_exp = 'modular_addons'
    let settle!: (status: 'delivered' | 'denied' | 'failed') => void
    mocks.sendEventWithStatus.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settle = done
    }))
    const host = mountSecurityPage()
    await flushUi()
    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    mounted!.unmount()
    mounted = undefined

    settle(delivered ? 'delivered' : 'failed')
    await flushUi()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('prevents an in-flight A1 request from clobbering A2 submitting state or confirmation after an A -> B -> A org switch', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    const pending: Array<(status: 'delivered' | 'denied' | 'failed') => void> = []
    mocks.sendEventWithStatus.mockImplementation(() => new Promise<'delivered' | 'denied' | 'failed'>((resolve) => {
      pending.push(resolve)
    }))

    currentOrganization.value = { gid: 'org-race-a' }
    const host = mountSecurityPage()
    await flushUi()

    // Start A1 on org-race-a.
    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    expect(pending).toHaveLength(1)
    expect(host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.disabled).toBe(true)

    // Switch A -> B -> A while A1 is still pending.
    currentOrganization.value = { gid: 'org-race-b' }
    await flushUi()
    currentOrganization.value = { gid: 'org-race-a' }
    await flushUi()

    // Start A2 on org-race-a while A1 is still pending.
    const ctaAfterReturn = host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!
    expect(ctaAfterReturn.disabled).toBe(false)
    ctaAfterReturn.click()
    await flushUi()
    expect(pending).toHaveLength(2)
    expect(host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.disabled).toBe(true)

    // A1 completes while A2 is still pending: must NOT clear A2's submitting state or fire toasts.
    pending[0]!('failed')
    await flushUi()
    expect(host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.disabled).toBe(true)
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).toBeNull()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()

    // A2 resolves cleanly and confirms.
    pending[1]!('delivered')
    await flushUi()
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).not.toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-cta"]')).toBeNull()
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)

    // Also verify late A3 failure after A4 has already confirmed does not overwrite A4's confirmation.
    currentOrganization.value = { gid: 'org-race-b' }
    await flushUi()
    currentOrganization.value = { gid: 'org-race-a' }
    await flushUi()

    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    expect(pending).toHaveLength(3)

    currentOrganization.value = { gid: 'org-race-b' }
    await flushUi()
    currentOrganization.value = { gid: 'org-race-a' }
    await flushUi()

    host.querySelector<HTMLButtonElement>('[data-test="security-sso-modular-addon-cta"]')!.click()
    await flushUi()
    expect(pending).toHaveLength(4)

    pending[3]!('delivered')
    await flushUi()
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).not.toBeNull()
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(2)

    pending[2]!('failed')
    await flushUi()
    expect(host.querySelector('[data-test="security-sso-modular-addon-requested"]')).not.toBeNull()
    expect(host.querySelector('[data-test="security-sso-modular-addon-cta"]')).toBeNull()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })
})
