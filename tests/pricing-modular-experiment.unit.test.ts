// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import ModularAddonsCard from '../src/components/billing/ModularAddonsCard.vue'
import { calculateModularAddonsQuote } from '../src/utils/modularAddonsCatalog.ts'

const {
  isNativeMock,
  openSupportMock,
  pushEventMock,
  toastSuccessMock,
} = vi.hoisted(() => ({
  isNativeMock: vi.fn(() => false),
  openSupportMock: vi.fn(),
  pushEventMock: vi.fn(),
  toastSuccessMock: vi.fn(),
}))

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
    error: vi.fn(),
  },
}))

vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => isNativeMock(),
}))

vi.mock('~/services/posthog', () => ({
  pushEvent: pushEventMock,
}))

vi.mock('~/services/support', () => ({
  openSupport: openSupportMock,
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

beforeEach(() => {
  isNativeMock.mockReset()
  isNativeMock.mockReturnValue(false)
  openSupportMock.mockReset()
  pushEventMock.mockReset()
  toastSuccessMock.mockReset()
  for (const key of Object.keys(routeState.query))
    delete routeState.query[key]
  delete (globalThis as Record<string, unknown>).posthog
  globalThis.sessionStorage?.clear?.()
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

  it('reactively updates when PostHog feature flags finish loading asynchronously', async () => {
    let flagValue: string | undefined
    const listeners: Array<() => void> = []
    const unsubscribeMock = vi.fn()
    ;(globalThis as Record<string, unknown>).posthog = {
      getFeatureFlag: vi.fn(() => flagValue),
      onFeatureFlags: vi.fn((cb: () => void) => {
        listeners.push(cb)
        return unsubscribeMock
      }),
    }

    const { api, unmount } = await mountExperiment()
    expect(api.variant.value).toBe('control')
    expect(api.flagsReady.value).toBe(false)

    flagValue = 'modular_addons'
    for (const cb of listeners)
      cb()

    expect(api.variant.value).toBe('modular_addons')
    expect(api.flagsReady.value).toBe(true)
    expect(api.canShowModularAddons.value).toBe(true)

    unmount()
    expect(unsubscribeMock).toHaveBeenCalledTimes(1)
  })

  it('supports explicit ?pricing_exp query override for QA and screenshots', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    const { api, unmount } = await mountExperiment()

    expect(api.variant.value).toBe('modular_addons')
    expect(api.flagsReady.value).toBe(true)
    expect(api.canShowModularAddons.value).toBe(true)

    routeState.query.pricing_exp = 'control'
    await nextTick()
    expect(api.variant.value).toBe('control')
    expect(api.canShowModularAddons.value).toBe(false)
    unmount()
  })

  it('blocks modular add-ons and events in native app store context', async () => {
    isNativeMock.mockReturnValue(true)
    routeState.query.pricing_exp = 'modular_addons'

    const { api, unmount } = await mountExperiment()
    expect(api.variant.value).toBe('modular_addons')
    expect(api.canShowModularAddons.value).toBe(false)

    api.trackExposure({ orgId: 'org-native', currentPlan: 'Maker', surface: 'plans_page' })
    api.trackAddonToggled({
      orgId: 'org-native',
      addonKey: 'custom_domain',
      selected: true,
      priceUsd: 19,
      currentPlan: 'Maker',
      surface: 'plans_page',
    })
    api.trackEnableRequested({
      orgId: 'org-native',
      addons: ['custom_domain'],
      quote: calculateModularAddonsQuote(['custom_domain'], 'month'),
      billingInterval: 'month',
      currentPlan: 'Maker',
      surface: 'plans_page',
    })

    expect(pushEventMock).not.toHaveBeenCalled()
    unmount()
  })

  it('deduplicates exposure events per session and surface, and sends rich toggle/request payloads', async () => {
    routeState.query.pricing_exp = 'modular_addons'
    const { api, unmount } = await mountExperiment()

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
    })

    const quote = calculateModularAddonsQuote(['sso_rbac', 'compliance_legal'], 'year')
    api.trackEnableRequested({
      orgId: 'org-123',
      addons: ['sso_rbac', 'compliance_legal'],
      quote,
      billingInterval: 'year',
      currentPlan: 'Team',
      surface: 'plans_page',
    })
    expect(pushEventMock).toHaveBeenLastCalledWith('pricing_addon_enable_requested', 'https://api.capgo.app', {
      org_id: 'org-123',
      addons: ['sso_rbac', 'compliance_legal'],
      addon_count: 2,
      raw_monthly_usd: 198,
      final_monthly_usd: 149,
      bundle_applied: 'security_delivery_bundle',
      billing_interval: 'year',
      current_plan: 'Team',
      surface: 'plans_page',
    })

    unmount()
  })
})

describe('ModularAddonsCard', () => {
  it('updates live quote, displays auto-bundle badge, submits request, and confirms inline', async () => {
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

    expect(submitBtn.disabled).toBe(false)
    submitBtn.click()
    await nextTick()

    expect(root.querySelector('[data-test="modular-addons-confirmation"]')).not.toBeNull()
    expect(toastSuccessMock).toHaveBeenCalledWith('modular-addons-request-toast')
    expect(pushEventMock).toHaveBeenLastCalledWith('pricing_addon_enable_requested', 'https://api.capgo.app', {
      org_id: 'org-demo',
      addons: ['sso_rbac', 'compliance_legal'],
      addon_count: 2,
      raw_monthly_usd: 198,
      final_monthly_usd: 149,
      bundle_applied: 'security_delivery_bundle',
      billing_interval: 'month',
      current_plan: 'Maker',
      surface: 'plans_page',
    })

    app.unmount()
    root.remove()
  })
})
