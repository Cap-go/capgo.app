import type { EventDeliveryStatus } from '~/services/tracking'
import type {
  ModularAddonBillingInterval,
  ModularAddonKey,
  ModularAddonsQuote,
} from '~/utils/modularAddonsCatalog'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { getLocalConfig } from '~/services/console'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { checkPermissionsWithStatus } from '~/services/permissions'
import { pushEvent } from '~/services/posthog'
import { sendEventWithStatus } from '~/services/tracking'
import { useMainStore } from '~/stores/main'

export type PricingModularVariant = 'control' | 'modular_addons'
export type PricingModularVariantSource = 'override' | 'flag' | 'fallback'
export type PricingModularSurface = 'plans_page' | 'security_sso_gate' | 'custom_domain_gate'
/**
 * `denied`: the caller cannot manage billing. `failed`: delivery could not be confirmed, can be retried.
 * `denied_unconfirmed`: denied now, but an earlier attempt of the same request may have been recorded.
 */
export type AddonEnableRequestResult = EventDeliveryStatus | 'denied_unconfirmed'

type PostHogFlagValue = string | boolean | undefined

interface PostHogFeatureFlagCallbackContext {
  errorsLoading?: boolean
}

interface PostHogFeatureFlagClient {
  getFeatureFlag?: (flag: string, options?: { send_event?: boolean }) => PostHogFlagValue
  onFeatureFlags?: (
    callback: (
      flags?: string[],
      variants?: Record<string, string | boolean>,
      context?: PostHogFeatureFlagCallbackContext,
    ) => void,
  ) => (() => void) | void
}

const FEATURE_FLAG_KEY = 'pricing-modular-addons-exp'
const QUERY_OVERRIDE_PARAM = 'pricing_exp'
const SESSION_EXPOSURE_PREFIX = 'capgo:pricing_modular_exp_exposed:'

interface PendingAddonRequest {
  event?: Parameters<typeof sendEventWithStatus>[0]
  /** Identical calls waiting for the permission check. */
  checking: number
  /** Identical calls in flight: they send the same event. */
  pending: number
  /** Monotonic attempt counter so stale overlapping calls cannot arm or clear retry retention. */
  latestAttemptId: number
  recorded: boolean
  /** The latest attempt ended without confirmation, so its retry should resolve delivered without resending. */
  keepRecordedForRetry: boolean
  /** An attempt ended without an acknowledgement, so it may have been recorded. */
  unconfirmed: boolean
  createdAt: number
}

/** After this long, asking again is a new request rather than a retry. */
const UNACKNOWLEDGED_REQUEST_TTL_MS = 60 * 60 * 1000

const exposedSessionKeys = new Set<string>()
/** Requests without an acknowledgement: they may still be recorded, so a retry must be the same event. */
const unacknowledgedRequests = new Map<string, PendingAddonRequest>()

export function resetPricingModularExposureSession() {
  exposedSessionKeys.clear()
  unacknowledgedRequests.clear()
}

function findUnacknowledgedRequest(key: string): PendingAddonRequest | undefined {
  const request = unacknowledgedRequests.get(key)
  if (!request || request.pending > 0 || request.checking > 0 || Date.now() - request.createdAt <= UNACKNOWLEDGED_REQUEST_TTL_MS)
    return request
  unacknowledgedRequests.delete(key)
  return undefined
}

function cleanupRequest(key: string, request: PendingAddonRequest) {
  if (unacknowledgedRequests.get(key) !== request)
    return
  if (request.pending > 0 || request.checking > 0)
    return
  if (request.recorded ? !request.keepRecordedForRetry : !request.unconfirmed)
    unacknowledgedRequests.delete(key)
}

function finishPermissionCheck(
  key: string,
  request: PendingAddonRequest,
  attemptId: number,
  outcome: 'delivered' | 'failed',
) {
  request.checking -= 1
  if (attemptId === request.latestAttemptId) {
    request.keepRecordedForRetry = outcome === 'failed'
      && (request.recorded || request.pending > 0 || request.checking > 0)
  }
  cleanupRequest(key, request)
}

function finishDelivery(
  key: string,
  request: PendingAddonRequest,
  attemptId: number,
  status: EventDeliveryStatus,
): AddonEnableRequestResult {
  request.pending -= 1
  request.recorded ||= status === 'delivered'
  request.unconfirmed ||= status === 'failed'
  if (attemptId === request.latestAttemptId) {
    request.keepRecordedForRetry = !request.recorded
      && (request.pending > 0 || request.checking > 0)
  }
  cleanupRequest(key, request)
  if (request.recorded)
    return 'delivered'
  return status === 'denied' ? deniedResult(request) : status
}

function deniedResult(request: PendingAddonRequest | undefined): AddonEnableRequestResult {
  return request && (request.recorded || request.unconfirmed || request.pending > 0) ? 'denied_unconfirmed' : 'denied'
}

function getPostHogClient(): PostHogFeatureFlagClient | undefined {
  return (globalThis as typeof globalThis & { posthog?: PostHogFeatureFlagClient }).posthog
}

function parseQueryOverride(raw: unknown): PricingModularVariant | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value === 'modular_addons' || value === 'control')
    return value
  return null
}

function readLocationQueryOverride(): PricingModularVariant | null {
  try {
    const search = globalThis.location?.search
    if (!search)
      return null
    const params = new URLSearchParams(search)
    return parseQueryOverride(params.get(QUERY_OVERRIDE_PARAM))
  }
  catch {
    return null
  }
}

function isValidFlagVariant(rawFlag: PostHogFlagValue): rawFlag is PricingModularVariant {
  return rawFlag === 'control' || rawFlag === 'modular_addons'
}

function normalizeFlagValue(rawFlag: PostHogFlagValue): PricingModularVariant {
  return rawFlag === 'modular_addons' ? 'modular_addons' : 'control'
}

function markExposureOnce(dedupeKey: string): boolean {
  if (exposedSessionKeys.has(dedupeKey))
    return false

  try {
    if (globalThis.sessionStorage?.getItem(dedupeKey) === '1') {
      exposedSessionKeys.add(dedupeKey)
      return false
    }
    globalThis.sessionStorage?.setItem(dedupeKey, '1')
  }
  catch {
    // Ignore storage failures (private browsing or non-browser environments).
  }

  exposedSessionKeys.add(dedupeKey)
  return true
}

export function usePricingModularExperiment() {
  const route = useRoute()
  const config = getLocalConfig()
  const main = useMainStore()
  const isNativeAppStore = isNativeAppStoreContext()

  const posthogFlagValue = ref<PostHogFlagValue>(undefined)
  const posthogFlagsLoaded = ref(false)
  const hasValidFlagAssignment = ref(false)
  let disposed = false

  function syncFromPostHog() {
    if (disposed || isNativeAppStore)
      return
    const client = getPostHogClient()
    const rawFlag = client?.getFeatureFlag?.(FEATURE_FLAG_KEY, { send_event: false })
    posthogFlagValue.value = rawFlag
    hasValidFlagAssignment.value = isValidFlagVariant(rawFlag)
    if (rawFlag !== undefined)
      posthogFlagsLoaded.value = true
  }

  let unsubscribe: (() => void) | void
  if (!isNativeAppStore) {
    syncFromPostHog()

    const client = getPostHogClient()
    unsubscribe = client?.onFeatureFlags?.((_flags, _variants, context) => {
      if (disposed)
        return
      if (!context?.errorsLoading)
        posthogFlagsLoaded.value = true
      syncFromPostHog()
    })
  }

  onBeforeUnmount(() => {
    disposed = true
    if (typeof unsubscribe === 'function')
      unsubscribe()
  })

  const queryOverride = computed<PricingModularVariant | null>(() => {
    const fromRoute = parseQueryOverride(route?.query?.[QUERY_OVERRIDE_PARAM])
    if (fromRoute)
      return fromRoute
    return readLocationQueryOverride()
  })

  const variant = computed<PricingModularVariant>(() => {
    if (queryOverride.value)
      return queryOverride.value
    return normalizeFlagValue(posthogFlagValue.value)
  })

  const variantSource = computed<PricingModularVariantSource>(() => {
    if (queryOverride.value !== null)
      return 'override'
    if (hasValidFlagAssignment.value)
      return 'flag'
    return 'fallback'
  })

  const flagsReady = computed(() => queryOverride.value !== null || posthogFlagsLoaded.value)

  const canShowModularAddons = computed(() => !isNativeAppStore && variant.value === 'modular_addons')

  watch(
    () => route?.query?.[QUERY_OVERRIDE_PARAM],
    () => {
      if (!queryOverride.value)
        syncFromPostHog()
    },
  )

  function trackExposure(params: {
    orgId: string
    currentPlan: string
    surface: PricingModularSurface
  }) {
    if (
      isNativeAppStore
      || !params.orgId
      || !flagsReady.value
      || queryOverride.value !== null
      || !hasValidFlagAssignment.value
    ) {
      return
    }

    const currentVariant = variant.value
    const dedupeKey = `${SESSION_EXPOSURE_PREFIX}${params.surface}:${params.orgId}:${currentVariant}`
    if (!markExposureOnce(dedupeKey))
      return

    pushEvent('pricing_modular_exp_exposed', config.apiHost, {
      org_id: params.orgId,
      current_plan: params.currentPlan,
      variant: currentVariant,
      surface: params.surface,
    })
  }

  function trackAddonToggled(params: {
    orgId: string
    addonKey: ModularAddonKey
    selected: boolean
    priceUsd: number
    currentPlan: string
    surface: PricingModularSurface
  }) {
    if (isNativeAppStore || !params.orgId)
      return

    pushEvent('pricing_addon_toggled', config.apiHost, {
      org_id: params.orgId,
      addon_key: params.addonKey,
      selected: params.selected,
      price_usd: params.priceUsd,
      current_plan: params.currentPlan,
      surface: params.surface,
      variant_source: variantSource.value,
    })
  }

  async function trackEnableRequested(params: {
    orgId: string
    addons: readonly ModularAddonKey[]
    quote: ModularAddonsQuote
    billingInterval: ModularAddonBillingInterval
    currentPlan: string
    surface: PricingModularSurface
  }): Promise<AddonEnableRequestResult> {
    if (isNativeAppStore || !params.orgId || params.addons.length === 0)
      return 'failed'

    // The session's account. main.user can still be the previous one after an expired session.
    const accountId = main.auth?.id ?? main.user?.id
    const requestedTags = {
      addons: [...params.addons],
      addon_count: params.addons.length,
      raw_monthly_usd: params.quote.rawMonthlyUsd,
      final_monthly_usd: params.quote.finalMonthlyUsd,
      bundle_applied: params.quote.appliedBundle,
      billing_interval: params.billingInterval,
      current_plan: params.currentPlan,
      surface: params.surface,
    }
    // Neither attribution nor selection order is part of the key: both can change between a lost request and its retry.
    const requestKey = JSON.stringify([accountId, params.orgId, { ...requestedTags, addons: [...params.addons].sort((a, b) => a.localeCompare(b)) }])
    // Look up and retain any active request before awaiting permissions so an overlapping
    // acknowledgement during the check does not cause a replacement call to send a second event.
    const request = findUnacknowledgedRequest(requestKey) ?? {
      checking: 0,
      pending: 0,
      latestAttemptId: 0,
      recorded: false,
      keepRecordedForRetry: false,
      unconfirmed: false,
      createdAt: Date.now(),
    }
    unacknowledgedRequests.set(requestKey, request)
    const attemptId = ++request.latestAttemptId
    request.checking += 1

    // Reading plans only needs org.read_billing; requesting a paid add-on is a
    // purchase action, so it needs the same permission as checkout.
    let permission: Awaited<ReturnType<typeof checkPermissionsWithStatus>>
    try {
      permission = await checkPermissionsWithStatus('org.update_billing', { orgId: params.orgId })
    }
    catch (error) {
      finishPermissionCheck(requestKey, request, attemptId, 'failed')
      throw error
    }

    if (permission === 'denied') {
      finishPermissionCheck(requestKey, request, attemptId, 'failed')
      return deniedResult(request)
    }
    if (permission !== 'allowed') {
      finishPermissionCheck(requestKey, request, attemptId, 'failed')
      return 'failed'
    }
    if (request.recorded) {
      const result = (main.auth?.id ?? main.user?.id) === accountId ? 'delivered' : 'failed'
      finishPermissionCheck(requestKey, request, attemptId, result)
      return result
    }

    request.event ??= {
      channel: 'billing',
      event: 'pricing_addon_enable_requested',
      org_id: params.orgId,
      tracking_version: 2,
      client_event_id: crypto.randomUUID(),
      timestamp: Date.now(),
      nonPersonTags: { ...requestedTags, variant: variant.value, variant_source: variantSource.value },
    }

    // Persist through the first-party Capgo API so ad-blockers or PostHog opt-out
    // never cause unrecorded requests to be confirmed to the user.
    if (attemptId === request.latestAttemptId)
      request.keepRecordedForRetry = false
    request.pending += 1
    request.checking -= 1
    const status = await sendEventWithStatus(request.event, { accountId })
    return finishDelivery(requestKey, request, attemptId, status)
  }

  return {
    variant,
    variantSource,
    flagsReady,
    canShowModularAddons,
    trackExposure,
    trackAddonToggled,
    trackEnableRequested,
  }
}
