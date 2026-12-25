// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref, watch } from 'vue'
import ModularAddonsCard from '../src/components/billing/ModularAddonsCard.vue'
import { resetPricingModularExposureSession } from '../src/composables/usePricingModularExperiment.ts'
import { calculateModularAddonsQuote } from '../src/utils/modularAddonsCatalog.ts'

const {
  checkPermissionsWithStatusMock,
  isNativeMock,
  openSupportMock,
  pushEventMock,
  sendEventWithStatusMock,
  toastErrorMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  checkPermissionsWithStatusMock: vi.fn(async () => 'allowed'),
  isNativeMock: vi.fn(() => false),
  openSupportMock: vi.fn(),
  pushEventMock: vi.fn(),
  sendEventWithStatusMock: vi.fn<() => Promise<'delivered' | 'denied' | 'failed'>>(async () => 'delivered'),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}))

const mainStore: { auth?: { id: string }, user?: { id: string } } = {}
const routeState = reactive({ query: {} as Record<string, string | undefined> })

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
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
    success: toastSuccessMock,
    error: toastErrorMock,
  },
}))

vi.mock('~/composables/useNativeChrome', () => ({
  nativeNavbarSegmentsSupported: ref(false),
  useNativeNavbarSegments: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => isNativeMock(),
}))

vi.mock('~/services/permissions', () => ({
  checkPermissionsWithStatus: checkPermissionsWithStatusMock,
}))

vi.mock('~/services/posthog', () => ({
  pushEvent: pushEventMock,
}))

vi.mock('~/services/support', () => ({
  openSupport: openSupportMock,
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => mainStore,
}))

vi.mock('~/services/tracking', () => ({
  sendEventWithStatus: sendEventWithStatusMock,
}))

async function mountExperiment() {
  const { usePricingModularExperiment } = await import('../src/composables/usePricingModularExperiment.ts')
  let api!: ReturnType<typeof usePricingModularExperiment>
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp(defineComponent({
    setup() {
      api = usePricingModularExperiment()
      return () => null
    },
  }))
  app.mount(root)
  return {
    api,
    unmount: () => {
      app.unmount()
      root.remove()
    },
  }
}

async function flushPromises() {
  await Promise.resolve()
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

beforeEach(() => {
  mainStore.auth = { id: 'user-1' }
  mainStore.user = { id: 'user-1' }
  checkPermissionsWithStatusMock.mockReset()
  checkPermissionsWithStatusMock.mockResolvedValue('allowed')
  isNativeMock.mockReset()
  isNativeMock.mockReturnValue(false)
  openSupportMock.mockReset()
  pushEventMock.mockReset()
  sendEventWithStatusMock.mockReset()
  sendEventWithStatusMock.mockResolvedValue('delivered')
  toastErrorMock.mockReset()
  toastSuccessMock.mockReset()
  for (const key of Object.keys(routeState.query))
    delete routeState.query[key]
  delete (globalThis as Record<string, unknown>).posthog
  globalThis.sessionStorage?.clear?.()
  resetPricingModularExposureSession()
})

afterEach(() => {
  document.body.innerHTML = ''
  delete (globalThis as Record<string, unknown>).posthog
})

describe('usePricingModularExperiment', () => {
  it('defaults safely to control when PostHog is not loaded', async () => {
    const { api, unmount } = await mountExperiment()
    expect(api.variant.value).toBe('control')
    expect(api.flagsReady.value).toBe(false)
    expect(api.canShowModularAddons.value).toBe(false)
    unmount()
  })

  it('reactively updates when PostHog feature flags finish loading asynchronously without emitting unguarded flag events', async () => {
    let flagValue: string | undefined
    const listeners: Array<() => void> = []
    const unsubscribeMock = vi.fn()
    const getFeatureFlagMock = vi.fn(() => flagValue)
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: getFeatureFlagMock,
      onFeatureFlags: vi.fn((cb: () => void) => {
        listeners.push(cb)
        return unsubscribeMock
      }),
    }

    const { api, unmount } = await mountExperiment()
    expect(api.variant.value).toBe('control')
    expect(api.flagsReady.value).toBe(false)
    expect(getFeatureFlagMock).toHaveBeenCalledWith('pricing-modular-addons-exp', { send_event: false })

    flagValue = 'modular_addons'
    for (const cb of listeners)
      cb()

    expect(api.variant.value).toBe('modular_addons')
    expect(api.flagsReady.value).toBe(true)
    expect(api.canShowModularAddons.value).toBe(true)
    expect(getFeatureFlagMock).toHaveBeenLastCalledWith('pricing-modular-addons-exp', { send_event: false })

    unmount()
    expect(unsubscribeMock).toHaveBeenCalledTimes(1)
  })

  it('records a fresh modular_addons exposure when PostHog transitions from control to modular_addons after flagsReady is already true', async () => {
    let flagValue: string | undefined = 'control'
    const listeners: Array<() => void> = []
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => flagValue),
      onFeatureFlags: vi.fn((cb: () => void) => {
        listeners.push(cb)
        return () => {}
      }),
    }

    const { api, unmount } = await mountExperiment()
    const stopWatch = watch(
      [api.flagsReady, api.variant],
      ([ready]) => {
        if (!ready)
          return
        api.trackExposure({ orgId: 'org-transition', currentPlan: 'Maker', surface: 'plans_page' })
        api.trackExposure({ orgId: 'org-transition', currentPlan: 'Maker', surface: 'security_sso_gate' })
      },
      { immediate: true },
    )

    expect(api.flagsReady.value).toBe(true)
    expect(api.variant.value).toBe('control')
    expect(pushEventMock).toHaveBeenCalledTimes(2)
    expect(pushEventMock).toHaveBeenNthCalledWith(1, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-transition',
      current_plan: 'Maker',
      variant: 'control',
      surface: 'plans_page',
    })
    expect(pushEventMock).toHaveBeenNthCalledWith(2, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-transition',
      current_plan: 'Maker',
      variant: 'control',
      surface: 'security_sso_gate',
    })

    // Simulate asynchronous PostHog flag update while flagsReady remains true.
    flagValue = 'modular_addons'
    for (const cb of listeners)
      cb()
    await nextTick()

    expect(api.flagsReady.value).toBe(true)
    expect(api.variant.value).toBe('modular_addons')
    expect(pushEventMock).toHaveBeenCalledTimes(4)
    expect(pushEventMock).toHaveBeenNthCalledWith(3, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-transition',
      current_plan: 'Maker',
      variant: 'modular_addons',
      surface: 'plans_page',
    })
    expect(pushEventMock).toHaveBeenNthCalledWith(4, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-transition',
      current_plan: 'Maker',
      variant: 'modular_addons',
      surface: 'security_sso_gate',
    })

    // Re-firing the same assignment stays deduplicated per (orgId, surface, variant).
    for (const cb of listeners)
      cb()
    await nextTick()
    expect(pushEventMock).toHaveBeenCalledTimes(4)

    stopWatch()
    unmount()
  })

  it('keeps modularVariant in the exposure watcher dependencies on both Plans.vue and Security.vue', () => {
    const plansSource = readFileSync(resolve(process.cwd(), 'src/pages/settings/organization/Plans.vue'), 'utf8')
    const securitySource = readFileSync(resolve(process.cwd(), 'src/pages/settings/organization/Security.vue'), 'utf8')

    expect(plansSource).toMatch(/watch\(\s*\[\s*\(\)\s*=>\s*currentOrganization\.value\?\.gid,[\s\S]*?modularFlagsReady,\s*modularVariant,/)
    expect(securitySource).toMatch(/watch\(\s*\[\s*\(\)\s*=>\s*currentOrganization\.value\?\.gid,[\s\S]*?modularFlagsReady,\s*modularVariant,/)
  })

  it('supports explicit ?pricing_exp query override for QA and screenshots without recording experiment exposures', async () => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'control'),
      onFeatureFlags: vi.fn(),
    }
    routeState.query.pricing_exp = 'modular_addons'
    const { api, unmount } = await mountExperiment()

    expect(api.variant.value).toBe('modular_addons')
    expect(api.variantSource.value).toBe('override')
    expect(api.flagsReady.value).toBe(true)
    expect(api.canShowModularAddons.value).toBe(true)

    api.trackExposure({ orgId: 'org-override', currentPlan: 'Maker', surface: 'plans_page' })
    expect(pushEventMock).not.toHaveBeenCalled()

    api.trackAddonToggled({
      orgId: 'org-override',
      addonKey: 'sso_rbac',
      selected: true,
      priceUsd: 99,
      currentPlan: 'Maker',
      surface: 'plans_page',
    })
    expect(pushEventMock).toHaveBeenCalledWith('pricing_addon_toggled', 'https://api.capgo.app', {
      org_id: 'org-override',
      addon_key: 'sso_rbac',
      selected: true,
      price_usd: 99,
      current_plan: 'Maker',
      surface: 'plans_page',
      variant_source: 'override',
    })

    await api.trackEnableRequested({
      orgId: 'org-override',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Maker',
      surface: 'plans_page',
    })
    expect(sendEventWithStatusMock).toHaveBeenLastCalledWith(expect.objectContaining({
      event: 'pricing_addon_enable_requested',
      nonPersonTags: expect.objectContaining({
        variant: 'modular_addons',
        variant_source: 'override',
      }),
    }), { accountId: 'user-1' })

    pushEventMock.mockClear()
    routeState.query.pricing_exp = 'control'
    await nextTick()
    expect(api.variant.value).toBe('control')
    expect(api.variantSource.value).toBe('override')
    expect(api.canShowModularAddons.value).toBe(false)
    api.trackExposure({ orgId: 'org-override', currentPlan: 'Maker', surface: 'plans_page' })
    expect(pushEventMock).not.toHaveBeenCalled()
    unmount()
  })

  it.each([
    ['unassigned (undefined)', undefined, false],
    ['flag off (false)', false, false],
    ['flag load error with no cached flag (errorsLoading: true)', undefined, true],
  ] as const)('keeps control UI and emits zero exposures when PostHog reports %s', async (_label, rawFlag, errorsLoading) => {
    const listeners: Array<(flags?: string[], variants?: Record<string, string | boolean>, context?: { errorsLoading?: boolean }) => void> = []
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => rawFlag),
      onFeatureFlags: vi.fn((cb: (flags?: string[], variants?: Record<string, string | boolean>, context?: { errorsLoading?: boolean }) => void) => {
        listeners.push(cb)
        return () => {}
      }),
    }

    const { api, unmount } = await mountExperiment()
    for (const cb of listeners)
      cb([], {}, errorsLoading ? { errorsLoading: true } : undefined)
    await nextTick()

    expect(api.variant.value).toBe('control')
    expect(api.variantSource.value).toBe('fallback')
    expect(api.canShowModularAddons.value).toBe(false)
    if (errorsLoading)
      expect(api.flagsReady.value).toBe(false)

    api.trackExposure({ orgId: 'org-unassigned', currentPlan: 'Maker', surface: 'plans_page' })
    expect(pushEventMock).not.toHaveBeenCalled()
    unmount()
  })

  it('preserves a valid cached modular_addons assignment when a subsequent PostHog reload reports errorsLoading', async () => {
    const listeners: Array<(flags?: string[], variants?: Record<string, string | boolean>, context?: { errorsLoading?: boolean }) => void> = []
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn((cb: (flags?: string[], variants?: Record<string, string | boolean>, context?: { errorsLoading?: boolean }) => void) => {
        listeners.push(cb)
        return () => {}
      }),
    }

    const { api, unmount } = await mountExperiment()
    expect(api.variant.value).toBe('modular_addons')
    expect(api.variantSource.value).toBe('flag')
    expect(api.flagsReady.value).toBe(true)
    expect(api.canShowModularAddons.value).toBe(true)

    for (const cb of listeners)
      cb([], {}, { errorsLoading: true })
    await nextTick()

    expect(api.variant.value).toBe('modular_addons')
    expect(api.variantSource.value).toBe('flag')
    expect(api.flagsReady.value).toBe(true)
    expect(api.canShowModularAddons.value).toBe(true)
    unmount()
  })

  it('blocks modular add-ons, PostHog flag lookups, and events in native app store context', async () => {
    isNativeMock.mockReturnValue(true)
    const getFeatureFlagMock = vi.fn(() => 'modular_addons')
    const onFeatureFlagsMock = vi.fn()
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: getFeatureFlagMock,
      onFeatureFlags: onFeatureFlagsMock,
    }
    routeState.query.pricing_exp = 'modular_addons'

    const { api, unmount } = await mountExperiment()
    expect(api.variant.value).toBe('modular_addons')
    expect(api.canShowModularAddons.value).toBe(false)
    expect(getFeatureFlagMock).not.toHaveBeenCalled()
    expect(onFeatureFlagsMock).not.toHaveBeenCalled()

    routeState.query.pricing_exp = undefined
    await nextTick()
    expect(getFeatureFlagMock).not.toHaveBeenCalled()

    api.trackExposure({ orgId: 'org-native', currentPlan: 'Maker', surface: 'plans_page' })
    api.trackAddonToggled({
      orgId: 'org-native',
      addonKey: 'custom_domain',
      selected: true,
      priceUsd: 19,
      currentPlan: 'Maker',
      surface: 'plans_page',
    })
    const delivered = await api.trackEnableRequested({
      orgId: 'org-native',
      addons: ['custom_domain'],
      quote: calculateModularAddonsQuote(['custom_domain'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Maker',
      surface: 'plans_page',
    })

    expect(delivered).toBe('failed')
    expect(checkPermissionsWithStatusMock).not.toHaveBeenCalled()
    expect(pushEventMock).not.toHaveBeenCalled()
    expect(sendEventWithStatusMock).not.toHaveBeenCalled()
    unmount()
  })

  it('deduplicates exposure events per session/surface/variant and persists enable requests through the first-party API', async () => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn(),
    }
    const { api, unmount } = await mountExperiment()
    expect(api.variantSource.value).toBe('flag')

    api.trackExposure({ orgId: 'org-123', currentPlan: 'Team', surface: 'plans_page' })
    api.trackExposure({ orgId: 'org-123', currentPlan: 'Team', surface: 'plans_page' })
    api.trackExposure({ orgId: 'org-123', currentPlan: 'Team', surface: 'security_sso_gate' })

    expect(pushEventMock).toHaveBeenCalledTimes(2)
    expect(pushEventMock).toHaveBeenNthCalledWith(1, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-123',
      current_plan: 'Team',
      variant: 'modular_addons',
      surface: 'plans_page',
    })
    expect(pushEventMock).toHaveBeenNthCalledWith(2, 'pricing_modular_exp_exposed', 'https://api.capgo.app', {
      org_id: 'org-123',
      current_plan: 'Team',
      variant: 'modular_addons',
      surface: 'security_sso_gate',
    })

    api.trackAddonToggled({
      orgId: 'org-123',
      addonKey: 'sso_rbac',
      selected: true,
      priceUsd: 99,
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    expect(pushEventMock).toHaveBeenLastCalledWith('pricing_addon_toggled', 'https://api.capgo.app', {
      org_id: 'org-123',
      addon_key: 'sso_rbac',
      selected: true,
      price_usd: 99,
      current_plan: 'Team',
      surface: 'plans_page',
      variant_source: 'flag',
    })

    const quote = calculateModularAddonsQuote(['sso_rbac', 'compliance_legal'], 'year')
    const delivered = await api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac', 'compliance_legal'],
      quote,
      billingInterval: 'year',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    expect(delivered).toBe('delivered')
    expect(checkPermissionsWithStatusMock).toHaveBeenCalledWith('org.update_billing', { orgId: 'org-123' })
    expect(sendEventWithStatusMock).toHaveBeenCalledWith({
      channel: 'billing',
      event: 'pricing_addon_enable_requested',
      org_id: 'org-123',
      tracking_version: 2,
      client_event_id: expect.any(String),
      timestamp: expect.any(Number),
      nonPersonTags: {
        addons: ['sso_rbac', 'compliance_legal'],
        addon_count: 2,
        raw_monthly_usd: 198,
        final_monthly_usd: 149,
        bundle_applied: 'security_delivery_bundle',
        billing_interval: 'year',
        current_plan: 'Team',
        surface: 'plans_page',
        variant: 'modular_addons',
        variant_source: 'flag',
      },
    }, { accountId: 'user-1' })

    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    const failedDelivery = await api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'security_sso_gate',
    })
    expect(failedDelivery).toBe('failed')

    unmount()
  })

  it('retries an unacknowledged request as the same event, and starts a new one for another request', async () => {
    const { api, unmount } = await mountExperiment()
    const request = (billingInterval: 'month' | 'year') => api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], billingInterval),
      billingInterval,
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    await request('month')
    await request('year')
    await request('month')
    await request('month')

    const [lost, other, retried, repeated] = (sendEventWithStatusMock.mock.calls as unknown as [{ client_event_id: string, timestamp: number }][])
      .map(([event]) => event)
    expect(retried.client_event_id).toBe(lost.client_event_id)
    expect(retried.timestamp).toBe(lost.timestamp)
    expect(other.client_event_id).not.toBe(lost.client_event_id)
    // Once acknowledged, asking again is a new request.
    expect(repeated.client_event_id).not.toBe(lost.client_event_id)
    unmount()
  })

  it('reuses the same client_event_id across composable remounts after an unacknowledged attempt', async () => {
    const firstMount = await mountExperiment()
    const params = {
      orgId: 'org-remount',
      addons: ['sso_rbac'] as const,
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month' as const,
      currentPlan: 'Team',
      surface: 'plans_page' as const,
    }

    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    await expect(firstMount.api.trackEnableRequested(params)).resolves.toBe('failed')
    firstMount.unmount()

    const secondMount = await mountExperiment()
    await expect(secondMount.api.trackEnableRequested(params)).resolves.toBe('delivered')
    await expect(secondMount.api.trackEnableRequested(params)).resolves.toBe('delivered')

    const [lost, retried, repeated] = (sendEventWithStatusMock.mock.calls as unknown as [{ client_event_id: string, timestamp: number }][])
      .map(([event]) => event)
    expect(retried.client_event_id).toBe(lost.client_event_id)
    expect(retried.timestamp).toBe(lost.timestamp)
    // Once acknowledged, a later request starts a fresh event identity.
    expect(repeated.client_event_id).not.toBe(lost.client_event_id)
    secondMount.unmount()
  })

  function requestSso(api: Awaited<ReturnType<typeof mountExperiment>>['api']) {
    return api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
  }
  const sentIds = () => (sendEventWithStatusMock.mock.calls as unknown as [{ client_event_id: string }][]).map(([event]) => event.client_event_id)

  it('never shares a pending request or its result with another user', async () => {
    const settle: Array<(status: 'delivered' | 'denied' | 'failed') => void> = []
    sendEventWithStatusMock.mockImplementation(() => new Promise<'delivered' | 'denied' | 'failed'>(done => settle.push(done)))
    const userA = await mountExperiment()
    const requestA = requestSso(userA.api)
    await flushPromises()
    userA.unmount()

    mainStore.auth = { id: 'user-2' }
    mainStore.user = { id: 'user-2' }
    const userB = await mountExperiment()
    const requestB = requestSso(userB.api)
    await flushPromises()
    settle[0]('delivered')
    await expect(requestA).resolves.toBe('delivered')
    settle[1]('failed')
    await expect(requestB).resolves.toBe('failed')
    expect(sentIds()[1]).not.toBe(sentIds()[0])
    userB.unmount()
  })

  it('sends for the account that asked, even when another one signs in during the permission check', async () => {
    let allow!: (status: string) => void
    checkPermissionsWithStatusMock.mockImplementationOnce(() => new Promise((done) => {
      allow = done
    }))
    const { api, unmount } = await mountExperiment()
    const request = requestSso(api)
    mainStore.auth = { id: 'user-2' }
    mainStore.user = { id: 'user-2' }
    allow('allowed')
    await request
    expect(sendEventWithStatusMock).toHaveBeenCalledExactlyOnceWith(expect.anything(), { accountId: 'user-1' })
    unmount()
  })

  it('identifies the account by the session, not by a profile left from an expired one', async () => {
    const { api, unmount } = await mountExperiment()
    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    await requestSso(api)
    // An expired session clears only main.auth: the next login can keep the old profile.
    mainStore.auth = { id: 'user-2' }
    await requestSso(api)
    expect(sentIds()[1]).not.toBe(sentIds()[0])
    expect(sendEventWithStatusMock).toHaveBeenLastCalledWith(expect.anything(), { accountId: 'user-2' })
    unmount()
  })

  it.each(['endpoint', 'permission check'])('keeps the unconfirmed state of an earlier request when the %s denies its retry after a remount', async (source) => {
    sendEventWithStatusMock.mockResolvedValueOnce('failed').mockResolvedValueOnce('denied')
    const first = await mountExperiment()
    await expect(requestSso(first.api)).resolves.toBe('failed')
    first.unmount()

    if (source === 'permission check')
      checkPermissionsWithStatusMock.mockResolvedValue('denied')
    const second = await mountExperiment()
    await expect(requestSso(second.api)).resolves.toBe('denied_unconfirmed')
    second.unmount()
  })

  it('forgets a request that was only denied', async () => {
    const { api, unmount } = await mountExperiment()
    sendEventWithStatusMock.mockResolvedValueOnce('denied')
    await expect(requestSso(api)).resolves.toBe('denied')
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sentIds()[1]).not.toBe(sentIds()[0])
    unmount()
  })

  it('starts a new event when the unconfirmed request is more than an hour old', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const { api, unmount } = await mountExperiment()
    sendEventWithStatusMock.mockResolvedValue('failed')
    await requestSso(api)
    now.mockReturnValue(1_800_000_000_000 + 59 * 60_000)
    await requestSso(api)
    now.mockReturnValue(1_800_000_000_000 + 61 * 60_000)
    await requestSso(api)
    now.mockRestore()
    const [lost, retried, later] = sentIds()
    expect(retried).toBe(lost)
    expect(later).not.toBe(lost)
    unmount()
  })

  it('retries the same event, attribution included, after the ?pricing_exp override is removed', async () => {
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => 'modular_addons'),
      onFeatureFlags: vi.fn(),
    }
    routeState.query.pricing_exp = 'modular_addons'
    const { api, unmount } = await mountExperiment()
    const request = () => api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    await request()
    delete routeState.query.pricing_exp
    await nextTick()
    expect(api.variantSource.value).toBe('flag')
    await request()

    const [lost, retried] = sendEventWithStatusMock.mock.calls as unknown as [unknown][]
    expect(retried).toEqual(lost)
    unmount()
  })

  it('retries the same event when the same add-ons were selected again in another order', async () => {
    const { api, unmount } = await mountExperiment()
    const request = (addons: ('sso_rbac' | 'compliance_legal')[]) => api.trackEnableRequested({
      orgId: 'org-123',
      addons,
      quote: calculateModularAddonsQuote(addons, 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    await request(['sso_rbac', 'compliance_legal'])
    await request(['compliance_legal', 'sso_rbac'])

    const [lost, retried] = sendEventWithStatusMock.mock.calls as unknown as [unknown][]
    expect(retried).toEqual(lost)
    unmount()
  })

  it('reports a denial by the endpoint as denied and still retries the same event later', async () => {
    const { api, unmount } = await mountExperiment()
    const request = () => api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    sendEventWithStatusMock.mockResolvedValueOnce('failed').mockResolvedValueOnce('denied')
    await expect(request()).resolves.toBe('failed')
    await expect(request()).resolves.toBe('denied_unconfirmed')
    await expect(request()).resolves.toBe('delivered')

    const [lost, denied, retried] = sendEventWithStatusMock.mock.calls as unknown as [unknown][]
    expect(denied).toEqual(lost)
    expect(retried).toEqual(lost)
    unmount()
  })

  it('keeps one identity for overlapping identical requests until all of them settled', async () => {
    const settle: Array<(status: 'delivered' | 'denied' | 'failed') => void> = []
    sendEventWithStatusMock.mockImplementation(() => new Promise<'delivered' | 'denied' | 'failed'>(done => settle.push(done)))
    const { api, unmount } = await mountExperiment()
    const request = () => api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    const ids = () => (sendEventWithStatusMock.mock.calls as unknown as [{ client_event_id: string }][]).map(([event]) => event.client_event_id)

    const first = request()
    const second = request()
    await flushPromises()
    settle[0]('delivered')
    await expect(first).resolves.toBe('delivered')

    // The first acknowledgement already recorded the shared event: an overlapping third call
    // resolves delivered without sending a duplicate request, and the second call stays covered.
    const third = request()
    await expect(third).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(new Set(ids()).size).toBe(1)

    // The same event is already recorded, so a lost acknowledgement is not a failure.
    settle[1]('failed')
    await expect(second).resolves.toBe('delivered')

    const next = request()
    await flushPromises()
    expect(ids()[2]).not.toBe(ids()[0])
    settle[2]('delivered')
    await next
    unmount()
  })

  it('does not send a duplicate event if an in-flight request is acknowledged while a replacement awaits permission', async () => {
    let settleSend!: (status: 'delivered' | 'denied' | 'failed') => void
    let settleSecondPermission!: (status: string) => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settleSend = done
    }))
    checkPermissionsWithStatusMock
      .mockResolvedValueOnce('allowed')
      .mockImplementationOnce(() => new Promise((done) => {
        settleSecondPermission = done
      }))

    const { api, unmount } = await mountExperiment()
    const first = requestSso(api)
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // Replacement starts while first is in flight and waits on its permission check.
    const second = requestSso(api)
    await flushPromises()

    // First request is acknowledged while replacement is still checking permission;
    // the recorded entry stays retained until the waiting check finishes.
    settleSend('delivered')
    await expect(first).resolves.toBe('delivered')

    // Once replacement's permission check passes, it sees the shared request was already recorded.
    settleSecondPermission('allowed')
    await expect(second).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // A later request started after acknowledgement begins a fresh event identity.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(sentIds()[1]).not.toBe(sentIds()[0])
    unmount()
  })

  it('fails instead of confirming delivered when another account signs in while an already-recorded replacement awaits permission', async () => {
    let settleSend!: (status: 'delivered' | 'denied' | 'failed') => void
    let settleSecondPermission!: (status: string) => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settleSend = done
    }))
    checkPermissionsWithStatusMock
      .mockResolvedValueOnce('allowed')
      .mockImplementationOnce(() => new Promise((done) => {
        settleSecondPermission = done
      }))

    const { api, unmount } = await mountExperiment()
    const first = requestSso(api)
    await flushPromises()

    const second = requestSso(api)
    await flushPromises()

    settleSend('delivered')
    await expect(first).resolves.toBe('delivered')

    mainStore.auth = { id: 'user-2' }
    mainStore.user = { id: 'user-2' }
    settleSecondPermission('allowed')
    await expect(second).resolves.toBe('failed')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('returns denied_unconfirmed when an in-flight request is acknowledged before a replacement permission check is denied', async () => {
    let settleSend!: (status: 'delivered' | 'denied' | 'failed') => void
    let settleSecondPermission!: (status: string) => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settleSend = done
    }))
    checkPermissionsWithStatusMock
      .mockResolvedValueOnce('allowed')
      .mockImplementationOnce(() => new Promise((done) => {
        settleSecondPermission = done
      }))

    const { api, unmount } = await mountExperiment()
    const first = requestSso(api)
    await flushPromises()

    const second = requestSso(api)
    await flushPromises()

    settleSend('delivered')
    await expect(first).resolves.toBe('delivered')

    settleSecondPermission('denied')
    await expect(second).resolves.toBe('denied_unconfirmed')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)
    unmount()
  })

  it.each([
    ['error', 'failed'],
    ['denied', 'denied_unconfirmed'],
  ] as const)('returns delivered without sending a duplicate when retrying after an acknowledged request overlapped a %s permission check', async (permission, expected) => {
    let settleSend!: (status: 'delivered' | 'denied' | 'failed') => void
    let settleSecondPermission!: (status: string) => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settleSend = done
    }))
    checkPermissionsWithStatusMock
      .mockResolvedValueOnce('allowed')
      .mockImplementationOnce(() => new Promise((done) => {
        settleSecondPermission = done
      }))

    const { api, unmount } = await mountExperiment()
    const first = requestSso(api)
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // Replacement starts while first is in flight and waits on its permission check.
    const second = requestSso(api)
    await flushPromises()

    // First request is acknowledged while replacement is still checking permission.
    settleSend('delivered')
    await expect(first).resolves.toBe('delivered')

    // Replacement's permission check ends without confirmation and shows Retry.
    settleSecondPermission(permission)
    await expect(second).resolves.toBe(expected)

    // Another unconfirmed retry still preserves the recorded state without sending.
    checkPermissionsWithStatusMock.mockResolvedValueOnce('error')
    await expect(requestSso(api)).resolves.toBe('failed')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // Allowed retry resolves delivered without sending a duplicate event and cleans up the entry.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // A later fresh submission sends a new event with a new client_event_id.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(sentIds()[1]).not.toBe(sentIds()[0])
    unmount()
  })

  it.each([
    ['error', 'failed'],
    ['denied', 'denied_unconfirmed'],
  ] as const)('returns delivered without duplicating when a replacement check returns %s before the in-flight request is acknowledged', async (permission, expected) => {
    let settleSend!: (status: 'delivered' | 'denied' | 'failed') => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settleSend = done
    }))
    checkPermissionsWithStatusMock
      .mockResolvedValueOnce('allowed')
      .mockResolvedValueOnce(permission)

    const { api, unmount } = await mountExperiment()
    const first = requestSso(api)
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // Replacement permission check ends before the in-flight request settles.
    await expect(requestSso(api)).resolves.toBe(expected)

    // In-flight request is then acknowledged.
    settleSend('delivered')
    await expect(first).resolves.toBe('delivered')

    // Allowed retry resolves delivered without sending a duplicate event and cleans up the entry.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // Subsequent fresh submission sends a new event.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(sentIds()[1]).not.toBe(sentIds()[0])
    unmount()
  })

  it.each([
    ['failed', 'failed'],
    ['denied', 'denied_unconfirmed'],
  ] as const)('returns delivered without sending a duplicate when a replacement delivery ends as %s before the first in-flight request is acknowledged', async (replacementStatus, expectedResult) => {
    const settle: Array<(status: 'delivered' | 'denied' | 'failed') => void> = []
    sendEventWithStatusMock
      .mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>(done => settle.push(done)))
      .mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>(done => settle.push(done)))

    const firstMount = await mountExperiment()
    const first = requestSso(firstMount.api)
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)
    firstMount.unmount()

    // Replacement after remount sends the same client_event_id and fails before attempt 1 settles.
    const secondMount = await mountExperiment()
    const second = requestSso(secondMount.api)
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(sentIds()[1]).toBe(sentIds()[0])

    settle[1]!(replacementStatus)
    await expect(second).resolves.toBe(expectedResult)

    // Attempt 1 is then acknowledged; entry stays retained for attempt 2's retry.
    settle[0]!('delivered')
    await expect(first).resolves.toBe('delivered')

    // Retry resolves delivered without sending a 3rd event (no new client_event_id).
    await expect(requestSso(secondMount.api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(new Set(sentIds()).size).toBe(1)

    // Subsequent fresh submission sends a new client_event_id.
    await expect(requestSso(secondMount.api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(3)
    expect(sentIds()[2]).not.toBe(sentIds()[0])
    secondMount.unmount()
  })

  it('resolves a replacement delivery directly as delivered when an earlier in-flight attempt is acknowledged first, then cleans up for fresh submissions', async () => {
    const settle: Array<(status: 'delivered' | 'denied' | 'failed') => void> = []
    sendEventWithStatusMock
      .mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>(done => settle.push(done)))
      .mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>(done => settle.push(done)))

    const firstMount = await mountExperiment()
    const first = requestSso(firstMount.api)
    await flushPromises()
    firstMount.unmount()

    const secondMount = await mountExperiment()
    const second = requestSso(secondMount.api)
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(sentIds()[1]).toBe(sentIds()[0])

    // Attempt 1 delivers while attempt 2 is in flight inside sendEventWithStatus.
    settle[0]!('delivered')
    await expect(first).resolves.toBe('delivered')

    // Attempt 2's transport fails, but the shared event is already recorded so attempt 2 resolves delivered and cleans up.
    settle[1]!('failed')
    await expect(second).resolves.toBe('delivered')

    // A later fresh submission starts a new client_event_id instead of short-circuiting.
    await expect(requestSso(secondMount.api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(3)
    expect(sentIds()[2]).not.toBe(sentIds()[0])
    secondMount.unmount()
  })

  it('retains a recorded entry for retry when a replacement delivery fails while an earlier attempt is still checking permissions and later delivers', async () => {
    let settleFirstPermission!: (status: string) => void
    let settleFirstSend!: (status: 'delivered' | 'denied' | 'failed') => void
    checkPermissionsWithStatusMock
      .mockImplementationOnce(() => new Promise((done) => {
        settleFirstPermission = done
      }))
      .mockResolvedValue('allowed')
    sendEventWithStatusMock
      .mockResolvedValueOnce('failed')
      .mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
        settleFirstSend = done
      }))

    const { api, unmount } = await mountExperiment()
    const first = requestSso(api)
    await flushPromises()

    // Replacement passes permission check quickly and fails delivery while attempt 1 is still checking.
    await expect(requestSso(api)).resolves.toBe('failed')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(1)

    // Attempt 1 then finishes checking permissions, sends the same event, and delivers.
    settleFirstPermission('allowed')
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    expect(sentIds()[1]).toBe(sentIds()[0])

    settleFirstSend('delivered')
    await expect(first).resolves.toBe('delivered')

    // Retry resolves delivered without sending a 3rd event.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)

    // Subsequent fresh submission sends a new client_event_id.
    await expect(requestSso(api)).resolves.toBe('delivered')
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(3)
    expect(sentIds()[2]).not.toBe(sentIds()[0])
    unmount()
  })

  it.each([
    ['denied', 'denied'],
    ['error', 'failed'],
  ])('sends nothing when the org.update_billing check is %s', async (permission, expected) => {
    checkPermissionsWithStatusMock.mockResolvedValue(permission)
    const { api, unmount } = await mountExperiment()
    const result = await api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac'],
      quote: calculateModularAddonsQuote(['sso_rbac'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Team',
      surface: 'plans_page',
    })

    expect(result).toBe(expected)
    expect(sendEventWithStatusMock).not.toHaveBeenCalled()
    unmount()
  })
})

async function mountCard(initialInterval: 'month' | 'year' = 'month', initialOrgId = 'org-demo') {
  routeState.query.pricing_exp = 'modular_addons'
  const orgId = ref(initialOrgId)
  const interval = ref(initialInterval)
  const onBillingAccessRequired = vi.fn()
  const root = document.createElement('div')
  document.body.appendChild(root)
  const app = createApp({
    render: () => h(ModularAddonsCard, {
      orgId: orgId.value,
      currentPlanName: 'Maker',
      surface: 'plans_page',
      initialInterval: interval.value,
      onBillingAccessRequired,
    }),
  })
  app.mount(root)
  await nextTick()
  const find = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-test="${name}"]`)
  return {
    root,
    orgId,
    interval,
    onBillingAccessRequired,
    find,
    selectSso: async () => {
      const checkbox = root.querySelector<HTMLInputElement>('[data-test="modular-addon-item-sso_rbac"] input')!
      checkbox.checked = true
      checkbox.dispatchEvent(new Event('change'))
      await nextTick()
    },
    submit: async () => {
      find('modular-addons-submit')!.click()
      await flushPromises()
    },
    unmount: () => {
      app.unmount()
      root.remove()
    },
  }
}

describe('ModularAddonsCard', () => {
  it('composes the shared section header with its badge, help text, and actions', async () => {
    const card = await mountCard()
    const header = card.root.querySelector('header')!

    expect(header.querySelector('h2')?.textContent).toContain('modular-addons-title')
    expect(header.textContent).toContain('modular-addons-early-access-badge')
    expect(header.textContent).toContain('modular-addons-free-forever-note')
    expect(header.querySelector('[data-test="modular-addons-interval-toggle"]')).not.toBeNull()

    expect(card.root.textContent).not.toContain('modular-addons-subtitle')
    card.find('modular-addons-toggle')!.click()
    await nextTick()
    expect(card.root.textContent).toContain('modular-addons-subtitle')
    card.unmount()
  })

  it('asks the page for billing access, without confirming or offering a retry, when billing cannot be updated', async () => {
    checkPermissionsWithStatusMock.mockResolvedValue('denied')
    const card = await mountCard()
    await card.selectSso()
    await card.submit()

    expect(card.onBillingAccessRequired).toHaveBeenCalledOnce()
    expect(sendEventWithStatusMock).not.toHaveBeenCalled()
    expect(card.find('modular-addons-requested')).toBeNull()
    expect(card.find('modular-addons-support')).toBeNull()
    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(false)
    expect(toastSuccessMock).not.toHaveBeenCalled()
    card.unmount()
  })

  it.each(['selector', 'initialInterval prop'])('clears the confirmation when the interval changes through the %s', async (source) => {
    const card = await mountCard()
    await card.selectSso()
    await card.submit()
    expect(card.find('modular-addons-requested')?.textContent).toContain('$99')

    if (source === 'selector')
      card.root.querySelector<HTMLButtonElement>('button[data-tab="year"]')!.click()
    else
      card.interval.value = 'year'
    await flushPromises()

    expect(card.find('modular-addons-requested')).toBeNull()
    expect(card.find('modular-addons-final-total')?.textContent).toContain('$990')

    await card.submit()
    expect(sendEventWithStatusMock).toHaveBeenLastCalledWith(expect.objectContaining({
      nonPersonTags: expect.objectContaining({ billing_interval: 'year' }),
    }), { accountId: 'user-1' })
    expect(card.find('modular-addons-requested')?.textContent).toContain('$990')
    card.unmount()
  })

  it('ignores a late yearly completion when initialInterval changes to monthly while the request is in flight', async () => {
    let acknowledgeYearly!: (status: 'delivered' | 'denied' | 'failed') => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      acknowledgeYearly = done
    }))
    const card = await mountCard('year')
    await card.selectSso()
    await card.submit()

    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(true)

    card.interval.value = 'month'
    await flushPromises()

    expect(card.find('modular-addons-requested')).toBeNull()
    expect(card.find('modular-addons-final-total')?.textContent).toContain('$99')
    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(false)

    acknowledgeYearly('delivered')
    await flushPromises()

    expect(card.find('modular-addons-requested')).toBeNull()
    expect(card.find('modular-addons-final-total')?.textContent).toContain('$99')
    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(false)
    expect(toastSuccessMock).not.toHaveBeenCalled()
    expect(toastErrorMock).not.toHaveBeenCalled()
    card.unmount()
  })

  it('prevents an in-flight A1 request from clobbering A2 submitting state or confirmation after an A -> B -> A org switch', async () => {
    const pending: Array<(status: 'delivered' | 'denied' | 'failed') => void> = []
    sendEventWithStatusMock.mockImplementation(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      pending.push(done)
    }))

    const card = await mountCard('month', 'org-a')
    await card.selectSso()
    await card.submit()
    expect(pending).toHaveLength(1)
    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(true)

    // Switch A -> B -> A while A1 is still pending.
    card.orgId.value = 'org-b'
    await flushPromises()
    card.orgId.value = 'org-a'
    await flushPromises()

    // Start request A2 on org-a while A1 is still pending.
    await card.selectSso()
    await card.submit()
    expect(pending).toHaveLength(2)
    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(true)

    // A1 fails while A2 is still in flight: must NOT clear A2's submitting state or fire an error toast.
    pending[0]!('failed')
    await flushPromises()
    expect(card.find<HTMLButtonElement>('modular-addons-submit')!.disabled).toBe(true)
    expect(card.find('modular-addons-requested')).toBeNull()
    expect(toastErrorMock).not.toHaveBeenCalled()
    expect(toastSuccessMock).not.toHaveBeenCalled()

    // A2 succeeds -> confirms cleanly.
    pending[1]!('delivered')
    await flushPromises()
    expect(card.find('modular-addons-requested')?.textContent).toContain('$99')
    expect(toastSuccessMock).toHaveBeenCalledTimes(1)

    // Also cover A1 failing late after A2 has already confirmed (start A3 -> B -> A -> A4 succeeds -> A3 fails).
    card.find('modular-addons-edit')!.click()
    await flushPromises()
    await card.submit()
    expect(pending).toHaveLength(3)

    card.orgId.value = 'org-b'
    await flushPromises()
    card.orgId.value = 'org-a'
    await flushPromises()
    await card.selectSso()
    await card.submit()
    expect(pending).toHaveLength(4)

    pending[3]!('delivered')
    await flushPromises()
    expect(card.find('modular-addons-requested')?.textContent).toContain('$99')
    expect(toastSuccessMock).toHaveBeenCalledTimes(2)

    pending[2]!('failed')
    await flushPromises()
    expect(card.find('modular-addons-requested')?.textContent).toContain('$99')
    expect(toastErrorMock).not.toHaveBeenCalled()
    card.unmount()
  })

  it('does not send the request again from the old error toast once a retry succeeded', async () => {
    sendEventWithStatusMock.mockResolvedValueOnce('failed')
    const card = await mountCard()
    await card.selectSso()
    await card.submit()
    const [, options] = toastErrorMock.mock.lastCall as unknown as [string, { action: { onClick: () => void } }]
    await card.submit()
    expect(card.find('modular-addons-requested')).not.toBeNull()

    options.action.onClick()
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledTimes(2)
    card.unmount()
  })

  it('asks for billing access when the endpoint denies the request, keeping support for an earlier unconfirmed one', async () => {
    const card = await mountCard()
    await card.selectSso()
    sendEventWithStatusMock.mockResolvedValueOnce('denied')
    await card.submit()
    expect(card.onBillingAccessRequired).toHaveBeenCalledOnce()
    expect(toastErrorMock).not.toHaveBeenCalled()
    expect(card.find('modular-addons-support')).toBeNull()

    // The unconfirmed attempt may have been recorded: the denial of its retry must not hide that.
    sendEventWithStatusMock.mockResolvedValueOnce('failed').mockResolvedValueOnce('denied')
    await card.submit()
    await card.submit()
    expect(card.onBillingAccessRequired).toHaveBeenCalledTimes(2)
    expect(toastErrorMock).toHaveBeenCalledOnce()
    expect(card.find('modular-addons-requested')).toBeNull()
    expect(card.find('modular-addons-support')).not.toBeNull()
    card.unmount()
  })

  it('keeps support when billing access is denied on a card mounted again after an unconfirmed request', async () => {
    sendEventWithStatusMock.mockResolvedValueOnce('failed').mockResolvedValueOnce('denied')
    const first = await mountCard()
    await first.selectSso()
    await first.submit()
    first.unmount()

    const second = await mountCard()
    await second.selectSso()
    await second.submit()
    expect(second.onBillingAccessRequired).toHaveBeenCalledOnce()
    expect(second.find('modular-addons-support')).not.toBeNull()
    second.unmount()
  })

  it('does not resend from the error toast after the card unmounted', async () => {
    sendEventWithStatusMock.mockResolvedValue('failed')
    const card = await mountCard()
    await card.selectSso()
    await card.submit()
    const [, options] = toastErrorMock.mock.lastCall as unknown as [string, { action: { onClick: () => void } }]
    // The Plans page unmounts the card on organization switch, so the orgId watcher never runs.
    card.unmount()

    options.action.onClick()
    await flushPromises()
    expect(sendEventWithStatusMock).toHaveBeenCalledOnce()
  })

  it.each([true, false])('reports nothing when the request completes after the card unmounted (delivered: %s)', async (delivered) => {
    let settle!: (status: 'delivered' | 'denied' | 'failed') => void
    sendEventWithStatusMock.mockImplementationOnce(() => new Promise<'delivered' | 'denied' | 'failed'>((done) => {
      settle = done
    }))
    const card = await mountCard()
    await card.selectSso()
    await card.submit()
    card.unmount()

    settle(delivered ? 'delivered' : 'failed')
    await flushPromises()
    expect(toastSuccessMock).not.toHaveBeenCalled()
    expect(toastErrorMock).not.toHaveBeenCalled()
  })

  it('uses accurate English toast copy without promising a 24-hour SLA or claiming lost acknowledgements were not recorded', () => {
    const enMessages = JSON.parse(readFileSync(resolve(process.cwd(), 'messages/en.json'), 'utf8')) as Record<string, string>
    expect(enMessages['modular-addons-request-toast']).not.toMatch(/24\s*hours?/i)
    expect(enMessages['modular-addons-request-toast']).toMatch(/recorded/i)
    expect(enMessages['modular-addons-request-error-toast']).toMatch(/couldn't confirm/i)
    expect(enMessages['modular-addons-request-error-toast']).not.toMatch(/was not recorded/i)
  })

  it('uses shared inline Tabs for billing interval, updates live quote, awaits delivery, and shows what was requested', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    const root = document.createElement('div')
    document.body.appendChild(root)
    const app = createApp({
      render: () => h(ModularAddonsCard, {
        orgId: 'org-demo',
        currentPlanName: 'Maker',
        surface: 'plans_page',
        initialInterval: 'month',
      }),
    })
    app.mount(root)
    await nextTick()

    const intervalToggle = root.querySelector<HTMLElement>('[data-test="modular-addons-interval-toggle"]')!
    expect(intervalToggle.tagName).toBe('FIELDSET')
    const monthTab = intervalToggle.querySelector<HTMLButtonElement>('button[data-tab="month"]')!
    const yearTab = intervalToggle.querySelector<HTMLButtonElement>('button[data-tab="year"]')!
    expect(monthTab.getAttribute('aria-pressed')).toBe('true')
    expect(yearTab.getAttribute('aria-pressed')).toBe('false')
    expect(yearTab.textContent).toContain('yearly-two-months-free')

    const submitBtn = root.querySelector<HTMLButtonElement>('[data-test="modular-addons-submit"]')!
    expect(submitBtn.disabled).toBe(true)

    const ssoCheckbox = root.querySelector<HTMLInputElement>('[data-test="modular-addon-item-sso_rbac"] input')!
    const complianceCheckbox = root.querySelector<HTMLInputElement>('[data-test="modular-addon-item-compliance_legal"] input')!

    ssoCheckbox.checked = true
    ssoCheckbox.dispatchEvent(new Event('change'))
    await nextTick()

    expect(root.querySelector('[data-test="modular-addons-bundle-badge"]')).toBeNull()
    expect(root.querySelector('[data-test="modular-addons-final-total"]')?.textContent).toContain('$99')

    complianceCheckbox.checked = true
    complianceCheckbox.dispatchEvent(new Event('change'))
    await nextTick()

    expect(root.querySelector('[data-test="modular-addons-bundle-badge"]')?.textContent).toContain('modular-addon-bundle-security-delivery')
    expect(root.querySelector('[data-test="modular-addons-final-total"]')?.textContent).toContain('$149')
    expect(root.querySelector('[data-test="modular-addons-raw-total"]')?.textContent).toContain('$198')

    // Switch to yearly via shared inline Tabs and back to monthly.
    yearTab.click()
    await nextTick()
    expect(yearTab.getAttribute('aria-pressed')).toBe('true')
    expect(root.querySelector('[data-test="modular-addons-final-total"]')?.textContent).toContain('$1,490')
    monthTab.click()
    await nextTick()
    expect(monthTab.getAttribute('aria-pressed')).toBe('true')

    expect(submitBtn.disabled).toBe(false)
    submitBtn.click()
    await flushPromises()

    expect(root.querySelector('[data-test="modular-addons-requested"]')).not.toBeNull()
    expect(toastSuccessMock).toHaveBeenCalledWith('modular-addons-request-toast', expect.objectContaining({
      description: expect.stringContaining('$149'),
      action: expect.objectContaining({ label: 'modular-addons-chat-support' }),
    }))
    expect(sendEventWithStatusMock).toHaveBeenLastCalledWith({
      channel: 'billing',
      event: 'pricing_addon_enable_requested',
      org_id: 'org-demo',
      tracking_version: 2,
      client_event_id: expect.any(String),
      timestamp: expect.any(Number),
      nonPersonTags: {
        addons: ['sso_rbac', 'compliance_legal'],
        addon_count: 2,
        raw_monthly_usd: 198,
        final_monthly_usd: 149,
        bundle_applied: 'security_delivery_bundle',
        billing_interval: 'month',
        current_plan: 'Maker',
        surface: 'plans_page',
        variant: 'modular_addons',
        variant_source: 'override',
      },
    }, { accountId: 'user-1' })

    app.unmount()
    root.remove()
  })

  it('exposes the add-on name, formatted price, and bundle coverage through the native checkbox label without an aria-label override', async () => {
    const card = await mountCard('month')
    const ssoItem = card.root.querySelector<HTMLElement>('[data-test="modular-addon-item-sso_rbac"]')!
    const complianceItem = card.root.querySelector<HTMLElement>('[data-test="modular-addon-item-compliance_legal"]')!

    const checkboxes = [...card.root.querySelectorAll<HTMLInputElement>('[data-test^="modular-addon-item-"] input[type="checkbox"]')]
    expect(checkboxes.length).toBeGreaterThan(0)
    for (const checkbox of checkboxes) {
      expect(checkbox.hasAttribute('aria-label')).toBe(false)
      expect(checkbox.hasAttribute('aria-describedby')).toBe(false)
      const label = checkbox.closest('label')
      expect(label).not.toBeNull()
      expect(label!.getAttribute('for')).toBe(checkbox.id)
      expect(checkbox.id).not.toBe('')
    }

    const ssoLabel = ssoItem.querySelector('label')!
    expect(ssoLabel.textContent).toContain('modular-addon-sso-rbac-name')
    expect(ssoLabel.textContent).toContain('$99')
    expect(ssoLabel.textContent).not.toContain('modular-addons-covered-by-bundle')

    const ssoCheckbox = ssoItem.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    const complianceCheckbox = complianceItem.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    ssoCheckbox.checked = true
    ssoCheckbox.dispatchEvent(new Event('change'))
    complianceCheckbox.checked = true
    complianceCheckbox.dispatchEvent(new Event('change'))
    await nextTick()

    expect(ssoLabel.textContent).toContain('modular-addons-covered-by-bundle')
    expect(complianceItem.querySelector('label')!.textContent).toContain('modular-addons-covered-by-bundle')
    card.unmount()
  })

  it('does not confirm on failed delivery, shows only a toast, keeps retry and support as buttons, and confirms when retry succeeds', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    sendEventWithStatusMock.mockResolvedValueOnce('failed').mockResolvedValueOnce('delivered')

    const root = document.createElement('div')
    document.body.appendChild(root)
    const app = createApp({
      render: () => h(ModularAddonsCard, {
        orgId: 'org-demo',
        currentPlanName: 'Maker',
        surface: 'plans_page',
        initialInterval: 'month',
      }),
    })
    app.mount(root)
    await nextTick()

    const ssoCheckbox = root.querySelector<HTMLInputElement>('[data-test="modular-addon-item-sso_rbac"] input')!
    ssoCheckbox.checked = true
    ssoCheckbox.dispatchEvent(new Event('change'))
    await nextTick()

    root.querySelector<HTMLButtonElement>('[data-test="modular-addons-submit"]')!.click()
    await flushPromises()

    const support = () => root.querySelector<HTMLButtonElement>('[data-test="modular-addons-support"]')!
    const submit = () => root.querySelector<HTMLButtonElement>('[data-test="modular-addons-submit"]')
    expect(root.querySelector('[data-test="modular-addons-requested"]')).toBeNull()
    expect(toastSuccessMock).not.toHaveBeenCalled()
    expect(toastErrorMock).toHaveBeenCalledWith('modular-addons-request-error-toast', expect.objectContaining({
      action: expect.objectContaining({ label: 'retry' }),
    }))
    // The toast is the only feedback: no alert box repeats its message.
    expect(root.querySelector('[role="alert"], [role="status"]')).toBeNull()
    expect(root.textContent).not.toContain('modular-addons-request-error-toast')

    expect(support().textContent).toContain('contact-support')
    support().click()
    expect(openSupportMock).toHaveBeenCalledTimes(1)

    expect(submit()!.textContent).toContain('retry')
    submit()!.click()
    await flushPromises()

    expect(root.querySelector('[data-test="modular-addons-requested"]')).not.toBeNull()
    expect(toastSuccessMock).toHaveBeenCalledWith('modular-addons-request-toast', expect.objectContaining({
      description: expect.stringContaining('$99'),
      action: expect.objectContaining({ label: 'modular-addons-chat-support' }),
    }))
    expect(root.textContent).not.toContain('modular-addons-request-toast')
    expect(submit()).toBeNull()

    support().click()
    expect(openSupportMock).toHaveBeenCalledTimes(2)
    root.querySelector<HTMLButtonElement>('[data-test="modular-addons-edit"]')!.click()
    await nextTick()
    expect(submit()!.textContent).toContain('modular-addons-enable-cta')
    expect(root.querySelector('[data-test="modular-addons-support"]')).toBeNull()

    app.unmount()
    root.remove()
  })
})
