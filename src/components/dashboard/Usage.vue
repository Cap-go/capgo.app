<script setup lang="ts">
import type { Plan } from '~/services/console'
import type { AppChartRefreshState, OrgChartRefreshState } from '~/services/dashboardRefresh'
import { storeToRefs } from 'pinia'
import colors from 'tailwindcss/colors'
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import PageHeader from '~/components/PageHeader.vue'
import RefreshButton from '~/components/RefreshButton.vue'
import { useDashboardRequestState } from '~/composables/useDashboardRequestState'
import BanknotesIcon from '~/icons/banknotes.svg?component'
import CalendarDaysIcon from '~/icons/calendar.svg?component'
import ChartBarIcon from '~/icons/chart-bar.svg?component'
import InformationInfo from '~/icons/info.svg?component'
import { invokeCapgoApi } from '~/services/capgoApi'
import { getPlans } from '~/services/console'
import { bytesToGb } from '~/services/conversion'
import {
  CHART_REFRESH_POLL_MS,
  CHART_REFRESH_TIMEOUT_MS,
  fetchAppChartRefreshState,
  fetchOrgChartRefreshState,
  isChartDataStale,
  isChartRefreshInProgress,
  isOrgCacheReadyForRefresh,
  parseDashboardRefreshTimestamp,
  requestAppChartRefresh,
  requestOrgChartRefresh,
  shouldAutoRequestChartRefresh,
} from '~/services/dashboardRefresh'
import { buildUsageByApp, createBillingProjector, createUsageDayIndex } from '~/services/dashboardUsageSeries'
import { addUtcDays, formatLocalDate, formatLocalDateTime, formatUtcDateTimeAsLocal, normalizeToUtcStartOfDay } from '~/services/date'
import { DEMO_APP_NAMES, generateDemoBandwidthData, generateDemoMauData, generateDemoStorageData } from '~/services/demoChartData'
import { useDashboardAppsStore } from '~/stores/dashboardApps'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { dashboardPlanFit } from '~/utils/organizationBilling'
import DeploymentStatsCard from './DeploymentStatsCard.vue'
import UpdateStatsCard from './UpdateStatsCard.vue'
import UsageCard from './UsageCard.vue'

const props = defineProps<{
  appId?: string
  appStatsRefreshRequestedAt?: string | null
  appStatsUpdatedAt?: string | null
  forceDemo?: boolean
}>()

const plans = ref<Plan[]>([])
const { t } = useI18n()

const noData = computed(() => false)
// const noData = computed(() => data.value.mau.length == 0)

const data = ref({
  mau: [] as number[],
  storageByteHours: [] as number[],
  bandwidth: [] as number[],
})

// Breakdowns are replaced as complete snapshots. Avoid tracking each app and day.
const dataByApp = shallowRef({
  mau: {} as { [appId: string]: number[] },
  storageByteHours: {} as { [appId: string]: number[] },
  bandwidth: {} as { [appId: string]: number[] },
})

const appNames = ref<{ [appId: string]: string }>({})

// Create computed properties to ensure reactivity when switching between modes
const mauData = computed(() => data.value.mau)
// Storage is billed in GB-hours: the chart shows GB-hours, never the bytes stored right now.
const storageData = computed(() => data.value.storageByteHours)
const bandwidthData = computed(() => data.value.bandwidth)
const mauDataByApp = computed(() => dataByApp.value.mau)
const storageDataByApp = computed(() => dataByApp.value.storageByteHours)
const bandwidthDataByApp = computed(() => dataByApp.value.bandwidth)

const reloadTrigger = ref(0) // Increment this to trigger reload in all charts

// Per-org cache for 30-day data: Map<orgId, cachedData>
const cacheByOrg = new Map<string, {
  endDay: number
  mau: number[]
  storageByteHours: number[]
  bandwidth: number[]
}>()

const cacheByOrgByApp = new Map<string, {
  mau: { [appId: string]: number[] }
  storageByteHours: { [appId: string]: number[] }
  bandwidth: { [appId: string]: number[] }
}>()

// View mode selectors for charts
const route = useRoute()
const router = useRouter()

// Initialize from URL parameters (default: cumulative=false, billingPeriod=false)
const showCumulative = ref(route.query.cumulative === 'true') // Switch 1: Daily vs Cumulative (daily by default)
const useBillingPeriod = ref(route.query.billingPeriod === 'true') // Switch 2: Billing Period vs Last 30 Days (last 30 days by default)

// Handle refresh=true parameter (used after demo app creation to ensure fresh data)
const needsForceRefresh = ref(route.query.refresh === 'true')
if (needsForceRefresh.value) {
  // Clear all caches to ensure fresh data is fetched
  cacheByOrg.clear()
  cacheByOrgByApp.clear()
  // Remove the refresh parameter from URL to prevent re-clearing on back navigation
  const query = { ...route.query }
  delete query.refresh
  router.replace({ query })
}

const main = useMainStore()
const organizationStore = useOrganizationStore()
const dashboardAppsStore = useDashboardAppsStore()
const dialogStore = useDialogV2Store()
let appOnlyRefresh = false
const localOrgStatsUpdatedAt = ref<string | null>(null)
const localOrgStatsRefreshRequestedAt = ref<string | null>(null)
const localAppStatsUpdatedAt = ref<string | null>(props.appStatsUpdatedAt ?? null)
const localAppStatsRefreshRequestedAt = ref<string | null>(props.appStatsRefreshRequestedAt ?? null)
const refreshStateClock = ref(Date.now())
const isRefreshPolling = ref(false)
const isAutomaticCheck = ref(false)
const INITIAL_RETRY_MS = 60_000
const MAX_RETRY_MS = 8 * INITIAL_RETRY_MS
const PUBLICATION_WAIT_MS = 60 * 60_000
interface AutoRefreshAttempt {
  delayMs: number
  retryAt: number
}
let autoRefresh: AutoRefreshAttempt | undefined
let refreshScopeGeneration = 0
let reconcileBeforeRequest = false
let retryWithoutStatusAt: number | undefined
let submission: { controller: AbortController, deadline: number, manual: boolean } | undefined
let refreshPollTimer: ReturnType<typeof setTimeout> | null = null
let pollDeadline: ReturnType<typeof setTimeout> | null = null
let pollController: AbortController | undefined
let refreshClockTimer: ReturnType<typeof setInterval> | null = null
const effectiveOrganization = computed(() => {
  if (props.appId)
    return organizationStore.getOrgByAppId(props.appId) ?? organizationStore.currentOrganization
  return organizationStore.currentOrganization
})

const currentScopeKey = computed(() => props.appId
  ? `app:${props.appId}`
  : `org:${effectiveOrganization.value?.gid ?? 'none'}`)
const usageLoading = useDashboardRequestState(() => `${currentScopeKey.value}:${useBillingPeriod.value}:${props.forceDemo}`)
const { isLoading, isRefreshing, error: loadError } = usageLoading
let disposed = false
const scopeStatsUpdatedAt = computed(() => props.appId ? localAppStatsUpdatedAt.value : localOrgStatsUpdatedAt.value)
const scopeStatsRefreshRequestedAt = computed(() => props.appId ? localAppStatsRefreshRequestedAt.value : localOrgStatsRefreshRequestedAt.value)
const awaitingAppPublication = computed(() => {
  const requested = localAppStatsRefreshRequestedAt.value
  return !!props.appId && !!requested
    && isOrgCacheReadyForRefresh(localAppStatsUpdatedAt.value, requested)
    && !isOrgCacheReadyForRefresh(localOrgStatsUpdatedAt.value, localAppStatsUpdatedAt.value)
})

const isCurrentScopeRefreshing = computed(() => isChartRefreshInProgress(scopeStatsRefreshRequestedAt.value, scopeStatsUpdatedAt.value, refreshStateClock.value))
const isCurrentScopeStale = computed(() => isChartDataStale(scopeStatsUpdatedAt.value, refreshStateClock.value))
const hasRefreshableScope = computed(() => {
  if (props.forceDemo)
    return false
  if (props.appId)
    return !!props.appId
  if (!effectiveOrganization.value?.gid || !dashboardAppsStore.isLoaded)
    return false
  if (dashboardAppsStore.appIds.length === 0)
    return false
  return true
})

const { dashboard } = storeToRefs(main)

const subscriptionAnchorStart = computed(() => {
  const start = effectiveOrganization.value?.subscription_start
  return start ? formatLocalDate(start) || t('unknown') : t('unknown')
})
const subscriptionAnchorEnd = computed(() => {
  const end = effectiveOrganization.value?.subscription_end
  return end ? formatLocalDate(end) || t('unknown') : t('unknown')
})
const lastRunDisplay = computed(() => {
  const source = scopeStatsUpdatedAt.value
  return formatUtcDateTimeAsLocal(source) || t('unknown')
})
const nextRunDisplay = computed(() => {
  const source = effectiveOrganization.value?.next_stats_update_at
  return source ? formatLocalDateTime(source) || t('unknown') : t('unknown')
})

// Confirmation logic for cumulative mode in 30-day view
async function handleCumulativeClick() {
  if (!useBillingPeriod.value) {
    // Show confirmation dialog when trying to enable cumulative in 30-day mode
    dialogStore.openDialog({
      title: t('cumulative'),
      description: t('confirm-switch-to-billing-period-for-cumulative'),
      buttons: [
        {
          text: t('cancel'),
          role: 'cancel',
        },
        {
          text: t('switch-to-billing-period'),
          role: 'primary',
          handler: () => {
            // Switch to billing period first, then enable cumulative
            useBillingPeriod.value = true
            showCumulative.value = true
          },
        },
      ],
    })
  }
  else {
    // Already in billing period, just toggle cumulative mode
    showCumulative.value = true
  }
}

// Function to update URL query parameters
function updateUrlParams() {
  const query = { ...route.query }

  // Only add to URL if different from defaults (daily is default)
  if (showCumulative.value) {
    query.cumulative = 'true'
  }
  else {
    delete query.cumulative
  }

  // Only add to URL if different from default (last 30 days is default)
  if (useBillingPeriod.value) {
    query.billingPeriod = 'true'
  }
  else {
    delete query.billingPeriod
  }

  // Use window.history.replaceState to avoid triggering route guards
  // This updates the URL without triggering navigation events
  const url = new URL(window.location.href)
  url.search = new URLSearchParams(query as Record<string, string>).toString()
  window.history.replaceState({}, '', url.toString())
}

// Function to clear dashboard-specific query parameters
function clearDashboardParams() {
  const query = { ...route.query }
  delete query.cumulative
  delete query.billingPeriod
  router.replace({ query })
}

function touchRefreshStateClock(now: number = Date.now()) {
  refreshStateClock.value = now
}

function syncLocalOrgRefreshState(state: { stats_refresh_requested_at: string | null, stats_updated_at: string | null }) {
  touchRefreshStateClock()
  localOrgStatsUpdatedAt.value = state.stats_updated_at ?? null
  localOrgStatsRefreshRequestedAt.value = state.stats_refresh_requested_at ?? null

  if (effectiveOrganization.value) {
    effectiveOrganization.value.stats_updated_at = state.stats_updated_at ?? effectiveOrganization.value.stats_updated_at
    effectiveOrganization.value.stats_refresh_requested_at = state.stats_refresh_requested_at ?? effectiveOrganization.value.stats_refresh_requested_at
  }
}

function clearUsageCaches() {
  const currentOrgId = effectiveOrganization.value?.gid ?? null
  const cacheKey = `${currentOrgId ?? 'none'}:${props.appId ?? 'org'}`
  cacheByOrg.delete(cacheKey)
  cacheByOrgByApp.delete(cacheKey)
}

// Set when the user asked for the refresh (Reload button): the app list is
// refetched too, so apps created elsewhere show up. Automatic refreshes keep it.
let pendingCatalogRefresh: symbol | undefined

function stopRefreshPolling() {
  pollController?.abort()
  pollController = undefined
  if (pollDeadline !== null) {
    clearTimeout(pollDeadline)
    pollDeadline = null
  }
  touchRefreshStateClock()
  if (refreshPollTimer !== null) {
    clearTimeout(refreshPollTimer)
    refreshPollTimer = null
  }
  isAutomaticCheck.value = false
  isRefreshPolling.value = false
}

async function reloadChartsAfterRefresh(options: { refreshAppCatalog?: boolean } = {}) {
  clearUsageCaches()
  await reloadAllCharts(options)
}

// An expired org request can still be waiting for publication. Allow one
// replacement only after another full timeout with no observed progress.
let expiredOrg: { requestedAt: string, updatedAt: string | null, retryAt: number } | undefined
let queuedOrgWork: { requestedAt: string, appId?: string, fallbackAt: number } | undefined
let unconfirmedReplacementFor: string | undefined
let pendingPublication: { requestedAt: string, recheckAt: number, publishedThrough: number } | undefined

function orgPublicationProgress(requestedAt: string | null, updatedAt: string | null) {
  if (!requestedAt)
    return 'pending'
  // Recomputing a completed app is only a last resort if publication fails.
  const waitMs = props.appId ? PUBLICATION_WAIT_MS : CHART_REFRESH_TIMEOUT_MS
  if (!expiredOrg || parseDashboardRefreshTimestamp(expiredOrg.requestedAt) !== parseDashboardRefreshTimestamp(requestedAt)) {
    expiredOrg = { requestedAt, updatedAt, retryAt: Date.now() + waitMs }
  }
  else if (expiredOrg.updatedAt !== updatedAt) {
    expiredOrg.updatedAt = updatedAt
    expiredOrg.retryAt = Date.now() + waitMs
  }
  if (Date.now() < expiredOrg.retryAt)
    return 'pending'
  return props.appId ? 'retry-app' : 'retry-org'
}

function observeReplacement(observed: string | null) {
  const previous = parseDashboardRefreshTimestamp(unconfirmedReplacementFor)
  const current = parseDashboardRefreshTimestamp(observed)
  if (!observed || previous === null || current === null || current < previous)
    return false
  if (current > previous) {
    // Scheduled and manual requests share a timestamp. An advance alone
    // can defer recovery, but cannot confirm that we queued work.
    pendingPublication = { requestedAt: observed, recheckAt: Date.now() + PUBLICATION_WAIT_MS, publishedThrough: previous }
    expiredOrg = undefined
    unconfirmedReplacementFor = undefined
  }
  return true
}

function replacementProgress(orgState: OrgChartRefreshState) {
  // The server can commit a replacement even if its response was lost.
  if (unconfirmedReplacementFor && !observeReplacement(orgState.stats_refresh_requested_at))
    return 'pending'
  if (!pendingPublication)
    return 'none'

  const request = parseDashboardRefreshTimestamp(orgState.stats_refresh_requested_at)
  const target = parseDashboardRefreshTimestamp(pendingPublication.requestedAt)
  if (request !== null && target !== null && request > target && orgState.stats_refresh_requested_at) {
    pendingPublication.requestedAt = orgState.stats_refresh_requested_at
    pendingPublication.recheckAt = Date.now() + PUBLICATION_WAIT_MS
    expiredOrg = undefined
  }
  const { requestedAt, recheckAt, publishedThrough } = pendingPublication
  if (isOrgCacheReadyForRefresh(orgState.stats_updated_at, requestedAt)) {
    pendingPublication = undefined
    return 'published'
  }
  if (!isOrgCacheReadyForRefresh(orgState.stats_refresh_requested_at, requestedAt))
    return 'pending'
  const updated = parseDashboardRefreshTimestamp(orgState.stats_updated_at)
  if (updated !== null && updated > publishedThrough) {
    pendingPublication.publishedThrough = updated
    return 'published'
  }
  if (Date.now() < recheckAt)
    return 'pending'
  return 'none'
}

function hasNewAppCalculation(app: AppChartRefreshState) {
  const displayed = parseDashboardRefreshTimestamp(localAppStatsUpdatedAt.value) ?? 0
  return (parseDashboardRefreshTimestamp(app.stats_updated_at) ?? 0) > displayed
}

function appRefreshProgress(app: AppChartRefreshState, org: OrgChartRefreshState) {
  // App calculation and organization publication finish independently.
  const requestedAt = app.stats_refresh_requested_at
  if (isOrgCacheReadyForRefresh(app.stats_updated_at, requestedAt))
    return isOrgCacheReadyForRefresh(org.stats_updated_at, app.stats_updated_at) ? 'ready' : orgPublicationProgress(app.stats_updated_at, org.stats_updated_at)

  if (reconcileBeforeRequest && hasNewAppCalculation(app) && isOrgCacheReadyForRefresh(org.stats_updated_at, app.stats_updated_at))
    return 'partial'
  return isChartRefreshInProgress(requestedAt, app.stats_updated_at) ? 'pending' : 'expired'
}

function orgRefreshProgress(org: OrgChartRefreshState) {
  const replacement = replacementProgress(org)
  if (replacement === 'pending')
    return 'pending'
  const requestedAt = org.stats_refresh_requested_at
  if (isOrgCacheReadyForRefresh(org.stats_updated_at, requestedAt))
    return 'ready'
  // Show completed work now and reconcile the later request separately.
  const displayed = parseDashboardRefreshTimestamp(localOrgStatsUpdatedAt.value) ?? 0
  const published = parseDashboardRefreshTimestamp(org.stats_updated_at) ?? 0
  if (replacement === 'published' || (reconcileBeforeRequest && published > displayed))
    return 'partial'
  if (isChartRefreshInProgress(requestedAt, org.stats_updated_at))
    return 'pending'
  return orgPublicationProgress(requestedAt, org.stats_updated_at)
}

async function checkOrgReplacement(orgId: string, signal: AbortSignal) {
  const work = queuedOrgWork
  const candidate = expiredOrg
  if (!work || !candidate)
    return 'retry-org'
  const requested = parseDashboardRefreshTimestamp(candidate.requestedAt)
  const tracked = parseDashboardRefreshTimestamp(work.requestedAt)
  if (requested === null || tracked === null || requested < tracked)
    return 'pending'
  if (requested > tracked) {
    queuedOrgWork = { requestedAt: candidate.requestedAt, fallbackAt: Date.now() + PUBLICATION_WAIT_MS }
    return 'pending'
  }
  if (Date.now() >= work.fallbackAt)
    return 'retry-org'

  // Avoid a status request per app. Only a single, demonstrably unfinished
  // calculation can justify an early retry of the whole organization.
  if (!work.appId)
    return 'pending'
  const app = await fetchAppChartRefreshState(work.appId, signal)
  if (signal.aborted || !isUnfinishedCalculation(app, orgId, work.requestedAt))
    return 'pending'
  return 'retry-org'
}

function isUnfinishedCalculation(app: AppChartRefreshState, orgId: string, requestedAt: string) {
  return app.owner_org === orgId
    && !isOrgCacheReadyForRefresh(app.stats_updated_at, requestedAt)
    && isOrgCacheReadyForRefresh(app.stats_refresh_requested_at, requestedAt)
    && !isChartRefreshInProgress(app.stats_refresh_requested_at, app.stats_updated_at)
}

// App readers can request unfinished work without organization read access.
function reconcileAppSubmission(app: AppChartRefreshState) {
  const requested = app.stats_refresh_requested_at
  if (!requested && isChartDataStale(app.stats_updated_at))
    return reconcileBeforeRequest ? 'unrequested' : 'pending'
  if (requested && !isOrgCacheReadyForRefresh(app.stats_updated_at, requested)
    && !isChartRefreshInProgress(requested, app.stats_updated_at)) {
    // An expired request supersedes the older calculation whose publication
    // we were waiting for. Keep the displayed timestamp until it publishes.
    if (isOrgCacheReadyForRefresh(requested, localAppStatsRefreshRequestedAt.value))
      localAppStatsRefreshRequestedAt.value = requested
    // A previous calculation may have published while the tab was asleep.
    if (!reconcileBeforeRequest || !localAppStatsUpdatedAt.value || !hasNewAppCalculation(app))
      return 'expired'
  }
}

async function readRefreshProgress(signal: AbortSignal) {
  const appId = props.appId
  const appState = appId ? await fetchAppChartRefreshState(appId, signal) : null
  if (signal.aborted)
    return false
  if (appState) {
    const decision = reconcileAppSubmission(appState)
    if (decision)
      return decision
  }
  const orgId = appState ? appState.owner_org : effectiveOrganization.value?.gid
  if (!orgId) {
    stopRefreshPolling()
    return false
  }
  const orgState = await fetchOrgChartRefreshState(orgId, signal, appId)
  if (signal.aborted)
    return false
  retryWithoutStatusAt = undefined
  const progress = appState ? appRefreshProgress(appState, orgState) : orgRefreshProgress(orgState)
  if (progress === 'retry-org')
    return checkOrgReplacement(orgId, signal)
  if (progress !== 'ready' && progress !== 'partial')
    return progress

  // A failed submission may have reached the server. Retry on this backoff
  // tick only when status shows no request and the data is still stale.
  const scope = appState ?? orgState
  if (reconcileBeforeRequest && !scope.stats_refresh_requested_at && isChartDataStale(scope.stats_updated_at))
    return 'unrequested'

  recordPublishedRefresh(appState, orgState, progress)
  return progress
}

function recordPublishedRefresh(appState: AppChartRefreshState | null, orgState: OrgChartRefreshState, progress: 'ready' | 'partial') {
  // Keep the pending timestamps until the organization can serve the charts.
  if (appState) {
    localAppStatsUpdatedAt.value = appState.stats_updated_at ?? null
    localAppStatsRefreshRequestedAt.value = appState.stats_refresh_requested_at ?? null
  }

  if (progress === 'ready') {
    queuedOrgWork = undefined
    expiredOrg = undefined
    unconfirmedReplacementFor = undefined
  }
  appOnlyRefresh = !!orgState.appOnly
  if (appOnlyRefresh)
    localOrgStatsUpdatedAt.value = orgState.stats_updated_at
  else
    syncLocalOrgRefreshState(orgState)
}

function stopPollingForRetry() {
  reconcileBeforeRequest = true
  // The clock also waits for the pending request to expire before retrying.
  if (autoRefresh)
    autoRefresh.retryAt = Date.now() + autoRefresh.delayMs
  stopRefreshPolling()
}

async function pollRefreshState(keepPolling = true) {
  const signal = pollController?.signal
  if (!signal || signal.aborted)
    return
  touchRefreshStateClock()
  try {
    const progress = await readRefreshProgress(signal)
    if (signal.aborted || !isRefreshPolling.value)
      return
    if (progress === 'partial') {
      stopPollingForRetry()
      await reloadChartsAfterRefresh()
      return
    }
    if (progress === 'ready') {
      reconcileBeforeRequest = false
      stopRefreshPolling()
      await reloadChartsAfterRefresh()
      return
    }
    if (!keepPolling) {
      stopPollingForRetry()
      // Only a confirmed unfinished app can be queued on the next clock tick.
      reconcileBeforeRequest = progress !== 'expired'
      return progress
    }
  }
  catch (error) {
    if (signal.aborted)
      return

    // A billing denial cannot be resolved by polling the same refresh every ten seconds.
    if (error instanceof Error && 'code' in error && error.code === 'CAPGO402') {
      retryWithoutStatusAt = undefined
      stopPollingForRetry()
      return
    }
    console.error('Error polling chart refresh state:', error)
    if (!keepPolling) {
      stopPollingForRetry()
      return 'unavailable'
    }
  }

  refreshPollTimer = setTimeout(() => {
    void pollRefreshState()
  }, CHART_REFRESH_POLL_MS)
}

function openPollWindow(automaticCheck = false, manual = false) {
  stopRefreshPolling()
  isAutomaticCheck.value = automaticCheck
  isRefreshPolling.value = true
  pollController = new AbortController()
  pollDeadline = setTimeout(() => {
    stopPollingForRetry()
    if (manual && retryWithoutStatusAt !== undefined) {
      void queueScopeRefresh()
      return
    }
    // A hung status transport cannot return the normal outage result.
    if (retryWithoutStatusAt !== undefined && Date.now() >= retryWithoutStatusAt)
      reconcileBeforeRequest = false
  }, manual && retryWithoutStatusAt !== undefined ? CHART_REFRESH_POLL_MS : CHART_REFRESH_TIMEOUT_MS)
}

function startRefreshPolling() {
  openPollWindow()
  refreshPollTimer = setTimeout(() => {
    void pollRefreshState()
  }, CHART_REFRESH_POLL_MS)
}

function trackRequestedRefresh(appId: string | undefined, requestedAt: string | null) {
  if (appId) {
    localAppStatsRefreshRequestedAt.value = requestedAt
    touchRefreshStateClock()
  }
  else {
    syncLocalOrgRefreshState({
      stats_updated_at: localOrgStatsUpdatedAt.value,
      stats_refresh_requested_at: requestedAt,
    })
  }

  if (!isCurrentScopeRefreshing.value)
    return false

  startRefreshPolling()
  return true
}

function cancelSubmission() {
  submission?.controller.abort()
  submission = undefined
}

function beginSubmission(auto?: AutoRefreshAttempt) {
  if (!auto) {
    // A competing request may already have reached the queue.
    reconcileBeforeRequest ||= !!autoRefresh
    pendingCatalogRefresh = Symbol('catalog refresh')
    refreshScopeGeneration++
    autoRefresh = undefined
  }

  cancelSubmission()
  const controller = new AbortController()
  submission = { controller, manual: !auto, deadline: Date.now() + CHART_REFRESH_TIMEOUT_MS }
  return controller
}

function acknowledgeSubmission(result: Awaited<ReturnType<typeof requestOrgChartRefresh>>, auto?: AutoRefreshAttempt, replacement?: typeof expiredOrg) {
  submission = undefined
  if (!props.appId && result.requested_at && result.queued_app_ids?.length) {
    queuedOrgWork = {
      requestedAt: result.requested_at,
      appId: result.queued_count === 1 && result.skipped_count === 0 ? result.queued_app_ids[0] : undefined,
      fallbackAt: Date.now() + PUBLICATION_WAIT_MS,
    }
  }
  // Even a deduplicated replacement acknowledges the request. Start a
  // fresh wait when the server returns the same timestamp and no new jobs.
  if (replacement) {
    pendingPublication = {
      requestedAt: result.requested_at ?? replacement.requestedAt,
      recheckAt: Date.now() + PUBLICATION_WAIT_MS,
      publishedThrough: parseDashboardRefreshTimestamp(replacement.updatedAt) ?? 0,
    }
  }
  unconfirmedReplacementFor = undefined
  retryWithoutStatusAt = undefined
  reconcileBeforeRequest = false
  // Active polling blocks retries, so a finite time is safe whatever the request returned.
  if (auto)
    auto.retryAt = Date.now() + auto.delayMs
}

function reconcileFailedSubmission() {
  if (!unconfirmedReplacementFor && !pendingPublication)
    retryWithoutStatusAt = Date.now() + PUBLICATION_WAIT_MS
  reconcileBeforeRequest = true
}

function handleSubmissionFailure(error: unknown, controller: AbortController, auto?: AutoRefreshAttempt) {
  if (controller.signal.aborted)
    return
  console.error('Error requesting chart refresh:', error)
  if (submission?.controller === controller)
    reconcileFailedSubmission()
  if (auto && auto === autoRefresh)
    auto.retryAt = Date.now() + auto.delayMs
}

async function queueScopeRefresh(auto?: AutoRefreshAttempt, replacement?: typeof expiredOrg): Promise<boolean> {
  if (!hasRefreshableScope.value || props.forceDemo || isRefreshPolling.value)
    return false

  const appId = props.appId
  const targetId = appId || effectiveOrganization.value?.gid
  if (!targetId)
    return false

  const controller = beginSubmission(auto)
  try {
    const result = appId
      ? await requestAppChartRefresh(appId, controller.signal)
      : await requestOrgChartRefresh(targetId, controller.signal)
    if (controller.signal.aborted)
      return false

    acknowledgeSubmission(result, auto, replacement)

    if (trackRequestedRefresh(appId, result.requested_at))
      return true

    if (auto) {
      // The server skips recently updated apps and returns the original request,
      // so a refresh that finished after polling stopped is only visible here.
      openPollWindow(true)
      await pollRefreshState(false)
    }
    else {
      await reloadChartsAfterRefresh({ refreshAppCatalog: true })
    }
    return false
  }
  catch (error) {
    handleSubmissionFailure(error, controller, auto)
    return false
  }
  finally {
    if (submission?.controller === controller)
      submission = undefined
  }
}

async function recheckPublication() {
  pendingCatalogRefresh = Symbol('catalog refresh')
  reconcileBeforeRequest = true
  autoRefresh = { delayMs: INITIAL_RETRY_MS, retryAt: Number.POSITIVE_INFINITY }
  await reconcileRefresh(autoRefresh, true)
}

function shouldRecheckPublication() {
  if (!hasRefreshableScope.value || submission || isRefreshPolling.value || isCurrentScopeRefreshing.value)
    return false

  // A denied or stalled read leaves the displayed timestamp behind the
  // request even when calculation has already finished on the server.
  if (reconcileBeforeRequest || !isOrgCacheReadyForRefresh(scopeStatsUpdatedAt.value, scopeStatsRefreshRequestedAt.value))
    return true
  if (props.appId)
    return !!expiredOrg || awaitingAppPublication.value
  return !!(expiredOrg || pendingPublication || unconfirmedReplacementFor || queuedOrgWork)
}

async function handleReloadClick() {
  if (submission?.manual)
    return

  // Cancel the read without turning an acknowledged no-op into an unknown submission.
  if (isAutomaticCheck.value)
    stopRefreshPolling()
  if (shouldRecheckPublication()) {
    await recheckPublication()
    return
  }
  if (props.forceDemo || !hasRefreshableScope.value || (!isCurrentScopeStale.value && !isCurrentScopeRefreshing.value)) {
    await reloadChartsAfterRefresh({ refreshAppCatalog: true })
    return
  }

  if (isCurrentScopeRefreshing.value || isRefreshPolling.value)
    return

  await queueScopeRefresh()
}

// Function to reload all chart data
async function reloadAllCharts(options: { refreshAppCatalog?: boolean } = {}) {
  // Force reload of main dashboard data
  // End date should be next UTC midnight to include all of today's UTC data
  const todayUtc = normalizeToUtcStartOfDay()
  const last30DaysEnd = addUtcDays(todayUtc, 1)
  const last30DaysStart = addUtcDays(todayUtc, -29)

  const orgId = effectiveOrganization.value?.gid
  const scopeKey = currentScopeKey.value
  if (props.appId && appOnlyRefresh) {
    reloadTrigger.value++
    await loadData(true)
    return
  }
  const request = usageLoading.start()
  const generation = refreshScopeGeneration
  if (options.refreshAppCatalog)
    pendingCatalogRefresh = Symbol('catalog refresh')
  const catalogRefresh = pendingCatalogRefresh
  try {
    await Promise.all([
      // Only an explicit refresh (?refresh=true, e.g. after creating an app)
      // refetches the app list; a usage stats refresh does not change it.
      dashboardAppsStore.fetchApps(!!catalogRefresh).then((loaded) => {
        if (loaded && catalogRefresh === pendingCatalogRefresh && generation === refreshScopeGeneration)
          pendingCatalogRefresh = undefined
        if (!disposed && scopeKey === currentScopeKey.value)
          reloadTrigger.value++
      }),
      orgId ? main.updateDashboard(orgId, last30DaysStart.toISOString(), last30DaysEnd.toISOString(), dashboardPlanFit(effectiveOrganization.value)) : Promise.resolve(),
    ])
    if (request.isCurrent())
      await loadData(true)
  }
  catch (error) {
    if (request.isCurrent()) {
      request.fail()
      console.error('Error refreshing dashboard usage:', error)
    }
  }
  finally {
    request.finish()
  }
}

// Expose function and state for parent components
defineExpose({
  clearDashboardParams,
  reloadTrigger,
  useBillingPeriod,
  showCumulative,
})

const allLimits = computed(() => {
  return plans.value.reduce((p, plan) => {
    const newP = {
      ...p,
    }
    newP.mau[plan.name] = plan.mau
    newP.storage[plan.name] = plan.storage
    return newP
  }, {
    mau: {} as any,
    storage: {} as any,
  })
})

const storageLimitHours = computed(() => {
  const start = effectiveOrganization.value?.subscription_start ? new Date(effectiveOrganization.value.subscription_start) : null
  const end = effectiveOrganization.value?.subscription_end ? new Date(effectiveOrganization.value.subscription_end) : null
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start)
    return 31 * 24
  return Math.ceil((end.getTime() - start.getTime()) / (60 * 60 * 1000))
})

// A plan with S GB of storage includes S x hours-in-cycle GB-hours.
const storageLimits = computed(() => {
  return Object.fromEntries(
    Object.entries(allLimits.value.storage as Record<string, number>).map(([planName, value]) => [
      planName,
      value * storageLimitHours.value,
    ]),
  )
})

async function getAppStats(rangeStart: Date, rangeEnd: Date) {
  if (props.appId) {
    const cached = main.dashboardOrgId === effectiveOrganization.value?.gid ? main.filterDashboard(props.appId) : []
    if (!appOnlyRefresh && !needsForceRefresh.value && cached.length > 0) {
      return {
        global: cached,
        byApp: {},
        appNames: {},
      }
    }

    const dateRange = `?from=${rangeStart.toISOString()}&to=${rangeEnd.toISOString()}&noAccumulate=true`
    const response = await invokeCapgoApi(`statistics/app/${props.appId}${dateRange}`, {
      method: 'GET',
    })

    if (response.error) {
      throw response.error
    }

    const global = (response.data ?? []) as any[]
    return {
      global: global.sort((a, b) => a.date.localeCompare(b.date)),
      byApp: {},
      appNames: {},
    }
  }

  return {
    global: main.dashboard,
    byApp: main.dashboardByapp,
    appNames: dashboardAppsStore.currentOrgId === effectiveOrganization.value?.gid ? dashboardAppsStore.appNames : {},
  }
}

async function getUsages(forceRefetch = false, isCurrent: () => boolean = () => true) {
  // Always work with last 30 UTC days of data
  // End date should be next UTC midnight to include all of today's UTC data
  const todayUtc = normalizeToUtcStartOfDay()
  const last30DaysEnd = addUtcDays(todayUtc, 1)
  const last30DaysStart = addUtcDays(todayUtc, -29)

  // Get billing period dates for filtering
  const billingStart = normalizeToUtcStartOfDay(new Date(effectiveOrganization.value?.subscription_start ?? new Date()))

  const currentOrgId = effectiveOrganization.value?.gid ?? null

  // Check per-org cache - only use if not forcing refetch
  const cacheKey = `${currentOrgId ?? 'none'}:${props.appId ?? 'org'}`
  const cachedData = cacheByOrg.get(cacheKey) ?? null
  const cachedDataByApp = cacheByOrgByApp.get(cacheKey) ?? null

  if (cachedData?.endDay === todayUtc.getTime() && !forceRefetch) {
    // Filter data based on billing period mode
    if (useBillingPeriod.value) {
      // Show only data within billing period
      const project = createBillingProjector(billingStart, todayUtc)
      data.value = project(cachedData)

      // Filter by-app data too if available
      if (cachedDataByApp && Object.keys(cachedDataByApp.mau).length > 0) {
        const newDataByApp = {
          mau: {} as { [appId: string]: number[] },
          storageByteHours: {} as { [appId: string]: number[] },
          bandwidth: {} as { [appId: string]: number[] },
        }
        Object.keys(cachedDataByApp.mau).forEach((appId) => {
          const appData = {
            mau: cachedDataByApp.mau[appId],
            storageByteHours: cachedDataByApp.storageByteHours[appId],
            bandwidth: cachedDataByApp.bandwidth[appId],
          }
          const filteredAppData = project(appData)
          newDataByApp.mau[appId] = filteredAppData.mau
          newDataByApp.storageByteHours[appId] = filteredAppData.storageByteHours
          newDataByApp.bandwidth[appId] = filteredAppData.bandwidth
        })
        dataByApp.value = newDataByApp
      }
    }
    else {
      // Show all 30 days from cache - deep copy to ensure reactivity
      data.value = {
        mau: [...cachedData.mau],
        storageByteHours: [...cachedData.storageByteHours],
        bandwidth: [...cachedData.bandwidth],
      }
      if (cachedDataByApp)
        dataByApp.value = cachedDataByApp
    }

    return
  }

  const { global: globalStats, byApp: byAppStats, appNames: appNamesMap } = await getAppStats(last30DaysStart, last30DaysEnd)
  if (!isCurrent())
    return

  // Create 30-day arrays
  const full30DayData = {
    mau: Array.from({ length: 30 }).fill(undefined) as number[],
    storageByteHours: Array.from({ length: 30 }).fill(undefined) as number[],
    bandwidth: Array.from({ length: 30 }).fill(undefined) as number[],
  }

  // Populate with data from last 30 days
  const dayIndex = createUsageDayIndex(last30DaysStart)
  globalStats.forEach((item) => {
    const index = dayIndex(item.date)
    if (index >= 0 && index < 30) {
      full30DayData.mau[index] = item.mau
      full30DayData.storageByteHours[index] = bytesToGb(item.storage_byte_hours ?? 0, 2)
      full30DayData.bandwidth[index] = bytesToGb(item.bandwidth ?? 0, 2)
    }
  })

  // Store in per-org cache
  cacheByOrg.set(cacheKey, { ...full30DayData, endDay: todayUtc.getTime() })

  // Process by-app data if available
  appNames.value = appNamesMap
  const full30DayDataByApp = buildUsageByApp(!props.appId && Array.isArray(byAppStats) ? byAppStats : [], last30DaysStart)

  // Store in per-org cache
  cacheByOrgByApp.set(cacheKey, full30DayDataByApp)
  dataByApp.value = full30DayDataByApp

  // Filter data based on billing period mode
  if (useBillingPeriod.value) {
    // Show only data within billing period
    const project = createBillingProjector(billingStart, todayUtc)
    data.value = project(full30DayData)

    // Filter by-app data too
    if (Object.keys(full30DayDataByApp.mau).length > 0) {
      const newDataByApp = {
        mau: {} as { [appId: string]: number[] },
        storageByteHours: {} as { [appId: string]: number[] },
        bandwidth: {} as { [appId: string]: number[] },
      }
      Object.keys(full30DayDataByApp.mau).forEach((appId) => {
        const appData = {
          mau: full30DayDataByApp.mau[appId],
          storageByteHours: full30DayDataByApp.storageByteHours[appId],
          bandwidth: full30DayDataByApp.bandwidth[appId],
        }
        const filteredAppData = project(appData)
        newDataByApp.mau[appId] = filteredAppData.mau
        newDataByApp.storageByteHours[appId] = filteredAppData.storageByteHours
        newDataByApp.bandwidth[appId] = filteredAppData.bandwidth
      })
      dataByApp.value = newDataByApp
    }
  }
  else {
    // Show all 30 days
    data.value = full30DayData
  }
}

async function loadDemoData() {
  // Generate demo data for payment failed state
  const demoMau = generateDemoMauData(30)
  const demoStorageByteHours = generateDemoStorageData(30).map(v => v / 1000 * 24) // MB stored all day -> GB-hours
  const demoBandwidth = generateDemoBandwidthData(30)

  data.value = {
    mau: demoMau,
    storageByteHours: demoStorageByteHours,
    bandwidth: demoBandwidth,
  }

  // Generate by-app breakdown for demo
  dataByApp.value = {
    mau: {
      'demo-app-1': generateDemoMauData(30).map(v => Math.round(v * 0.6)),
      'demo-app-2': generateDemoMauData(30).map(v => Math.round(v * 0.4)),
    },
    storageByteHours: {
      'demo-app-1': generateDemoStorageData(30).map(v => v / 1000 * 0.6 * 24),
      'demo-app-2': generateDemoStorageData(30).map(v => v / 1000 * 0.4 * 24),
    },
    bandwidth: {
      'demo-app-1': generateDemoBandwidthData(30).map(v => v * 0.6),
      'demo-app-2': generateDemoBandwidthData(30).map(v => v * 0.4),
    },
  }
  appNames.value = DEMO_APP_NAMES
}

async function loadData(forceRefetch = false) {
  if (!props.forceDemo && !props.appId && main.dashboardOrgId !== effectiveOrganization.value?.gid)
    return

  const request = usageLoading.start()
  try {
    if (props.forceDemo)
      await loadDemoData()
    else
      await getUsages(forceRefetch, request.isCurrent)
  }
  catch (error) {
    if (request.isCurrent()) {
      request.fail()
      console.error('Error loading dashboard usage:', error)
    }
  }
  finally {
    request.finish()
  }
}

async function ensureDashboard() {
  const orgId = effectiveOrganization.value?.gid
  if (props.forceDemo || !orgId || (main.dashboardOrgId === orgId && main.dashboardPlanOrgId === orgId))
    return
  const scopeKey = currentScopeKey.value
  const request = usageLoading.start()
  try {
    await main.updateDashboard(orgId, undefined, undefined, dashboardPlanFit(effectiveOrganization.value))
  }
  catch (error) {
    if (!disposed && scopeKey === currentScopeKey.value && !props.forceDemo) {
      if (main.dashboardOrgId !== orgId) {
        const failure = usageLoading.start()
        failure.fail()
        failure.finish()
      }
      console.error('Error fetching dashboard usage:', error)
    }
  }
  finally {
    request.finish()
  }
}

watch([currentScopeKey, () => props.forceDemo], () => {
  if (needsForceRefresh.value) {
    needsForceRefresh.value = false
    void reloadAllCharts({ refreshAppCatalog: true })
  }
  else {
    void ensureDashboard()
  }
}, { immediate: true })

watch([dashboard, () => main.dashboardOrgId, currentScopeKey, () => props.forceDemo], (_values, previous) => {
  if (previous && previous[2] !== currentScopeKey.value) {
    data.value = { mau: [], storageByteHours: [], bandwidth: [] }
    dataByApp.value = { mau: {}, storageByteHours: {}, bandwidth: {} }
    appNames.value = {}
  }
  void loadData(true)
}, { immediate: true })

watch(() => dashboardAppsStore.appNames, (names) => {
  if (!props.forceDemo && !props.appId && dashboardAppsStore.currentOrgId === effectiveOrganization.value?.gid)
    appNames.value = names
})

// Watch view mode changes and refetch data only when needed
watch([showCumulative, useBillingPeriod], async (newValues, oldValues) => {
  const [, newBillingPeriod] = newValues
  const [, oldBillingPeriod] = oldValues || [null, null]

  // Force daily mode when switching to Last 30 Days (cumulative doesn't make sense)
  if (!newBillingPeriod && oldBillingPeriod !== null) {
    showCumulative.value = false
  }

  // Reprocess data when billing period mode changes - use cached data if available
  if (newBillingPeriod !== oldBillingPeriod && oldBillingPeriod !== null) {
    if (!props.forceDemo && !props.appId && main.dashboardOrgId !== effectiveOrganization.value?.gid)
      await ensureDashboard()
    else
      await loadData(false)
  }

  // Update URL parameters
  updateUrlParams()
})

// Watch for URL parameter changes (e.g., browser back/forward)
watch(() => route.query, (newQuery) => {
  const newCumulative = newQuery.cumulative === 'true' // daily is default
  const newBillingPeriod = newQuery.billingPeriod === 'true' // last 30 days is default

  if (showCumulative.value !== newCumulative) {
    showCumulative.value = newCumulative
  }
  if (useBillingPeriod.value !== newBillingPeriod) {
    useBillingPeriod.value = newBillingPeriod
  }
}, { deep: true })

watch(() => props.appStatsUpdatedAt, (value) => {
  touchRefreshStateClock()
  localAppStatsUpdatedAt.value = value ?? null
}, { immediate: true })

watch(() => props.appStatsRefreshRequestedAt, (value) => {
  touchRefreshStateClock()
  localAppStatsRefreshRequestedAt.value = value ?? null
}, { immediate: true })

watch(() => [
  effectiveOrganization.value?.gid ?? null,
  effectiveOrganization.value?.stats_updated_at ?? null,
  effectiveOrganization.value?.stats_refresh_requested_at ?? null,
], ([, updatedAt, requestedAt]) => {
  syncLocalOrgRefreshState({
    stats_refresh_requested_at: requestedAt,
    stats_updated_at: updatedAt,
  })
}, { immediate: true })

watch(currentScopeKey, () => {
  // Returning to the same scope must not revive requests from the previous visit.
  refreshScopeGeneration++
  cancelSubmission()
  appOnlyRefresh = false
  queuedOrgWork = undefined
  expiredOrg = undefined
  unconfirmedReplacementFor = undefined
  pendingPublication = undefined
  pendingCatalogRefresh = undefined
  retryWithoutStatusAt = undefined
  reconcileBeforeRequest = false
  autoRefresh = undefined
  stopRefreshPolling()
}, { flush: 'sync' })

watch(isCurrentScopeStale, (isStale) => {
  if (!isStale) {
    autoRefresh = undefined
  }
})

function reconcileExistingRequest() {
  // A returning dashboard may have missed calculation or publication while
  // unmounted. It has no list of queued apps to justify an early replacement.
  const requestedAt = scopeStatsRefreshRequestedAt.value
  if (props.appId) {
    // The parent can still be loading status. Even a finished calculation
    // needs confirmation that the organization has published its result.
    reconcileBeforeRequest = !scopeStatsUpdatedAt.value
      || !isOrgCacheReadyForRefresh(scopeStatsUpdatedAt.value, requestedAt)
      || !isOrgCacheReadyForRefresh(localOrgStatsUpdatedAt.value, scopeStatsUpdatedAt.value)
    return
  }
  if (requestedAt && !isOrgCacheReadyForRefresh(scopeStatsUpdatedAt.value, requestedAt)) {
    reconcileBeforeRequest = true
    queuedOrgWork ??= { requestedAt, fallbackAt: Date.now() + PUBLICATION_WAIT_MS }
  }
}

async function reconcileRefresh(attempt: AutoRefreshAttempt, manual = false) {
  attempt.retryAt = Date.now() + attempt.delayMs
  openPollWindow(true, manual)
  const progress = await pollRefreshState(false)
  if (autoRefresh !== attempt || disposed)
    return
  const outage = progress === 'unavailable' && retryWithoutStatusAt !== undefined && (manual || Date.now() >= retryWithoutStatusAt)
  if (progress === 'unrequested' || progress === 'retry-app' || outage) {
    expiredOrg = undefined
    await queueScopeRefresh(manual ? undefined : attempt)
  }
  else if (progress === 'retry-org' && expiredOrg) {
    // A lost response may hide accepted work. Start a fresh observation
    // window unless the server confirms it queued work.
    const replacement = expiredOrg
    unconfirmedReplacementFor = replacement.requestedAt
    expiredOrg = undefined
    await queueScopeRefresh(attempt, replacement)
  }
}

watch(() => ({
  canRefresh: hasRefreshableScope.value,
  forceDemo: !!props.forceDemo,
  key: currentScopeKey.value,
  now: refreshStateClock.value,
  awaitingPublication: awaitingAppPublication.value,
  shouldAutoRequest: shouldAutoRequestChartRefresh(
    scopeStatsUpdatedAt.value,
    scopeStatsRefreshRequestedAt.value,
    refreshStateClock.value,
  ),
}), async (state) => {
  if (!state.canRefresh || state.forceDemo || (!state.shouldAutoRequest && !state.awaitingPublication))
    return
  if (submission || isRefreshPolling.value || (autoRefresh && state.now < autoRefresh.retryAt))
    return

  if (state.awaitingPublication)
    reconcileBeforeRequest = true
  else if (!autoRefresh && !reconcileBeforeRequest)
    reconcileExistingRequest()

  // Keep the existing clock, but only retry failed requests after 1, 2, 4, then 8 minutes.
  autoRefresh = {
    delayMs: autoRefresh ? Math.min(autoRefresh.delayMs * 2, MAX_RETRY_MS) : INITIAL_RETRY_MS,
    retryAt: Number.POSITIVE_INFINITY,
  }
  if (reconcileBeforeRequest)
    await reconcileRefresh(autoRefresh)
  else
    await queueScopeRefresh(autoRefresh)
}, { immediate: true })

watch(() => ({
  canRefresh: hasRefreshableScope.value,
  key: currentScopeKey.value,
  refreshing: isCurrentScopeRefreshing.value,
}), (state) => {
  if (!state.canRefresh || !state.refreshing || isRefreshPolling.value)
    return

  // Work observed on entry has no local submission acknowledgment.
  // Keep the publication grace period even if the first status read fails.
  const requestedAt = scopeStatsRefreshRequestedAt.value
  if (!props.appId && requestedAt && queuedOrgWork?.requestedAt !== requestedAt)
    queuedOrgWork = { requestedAt, fallbackAt: Date.now() + PUBLICATION_WAIT_MS }
  startRefreshPolling()
}, { immediate: true })

onMounted(() => {
  refreshClockTimer = setInterval(() => {
    if (submission && Date.now() >= submission.deadline) {
      cancelSubmission()
      reconcileFailedSubmission()
      autoRefresh = undefined
    }
    touchRefreshStateClock()
  }, CHART_REFRESH_POLL_MS)

  if (main.plans?.length) {
    plans.value = main.plans
  }
  else {
    void getPlans().then((result) => {
      if (!disposed)
        plans.value = result
    }).catch(error => console.error('Error loading dashboard plans:', error))
  }
})

onBeforeUnmount(() => {
  disposed = true
  cancelSubmission()
  if (refreshClockTimer !== null) {
    clearInterval(refreshClockTimer)
    refreshClockTimer = null
  }
  stopRefreshPolling()
})
</script>

<template>
  <!-- Header & View Mode Selectors -->
  <PageHeader
    class="mb-5"
    :title="t('usage')"
    :help="t('usage-page-description')"
    :help-label="t('section-intro-question-usage')"
    docs-url="https://capgo.app/docs/webapp/payment/"
  >
    <template v-if="!noData" #actions>
      <!-- Daily vs Cumulative Switch -->
      <div class="flex items-center p-1 space-x-1 bg-gray-200 rounded-lg dark:bg-gray-800">
        <button
          type="button"
          class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3"
          :class="[!showCumulative || !useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
          :aria-label="t('daily')"
          @click="showCumulative = false"
        >
          <CalendarDaysIcon class="w-4 h-4" />
          <span class="hidden sm:inline">{{ t('daily') }}</span>
        </button>
        <button
          type="button"
          class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3"
          :class="[
            showCumulative && useBillingPeriod
              ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
              : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white',
          ]"
          :aria-label="t('cumulative')"
          @click="handleCumulativeClick"
        >
          <ChartBarIcon class="w-4 h-4" />
          <span class="hidden sm:inline">{{ t('cumulative') }}</span>
        </button>
      </div>

      <!-- Billing Period vs Last 30 Days Switch -->
      <div class="flex items-center p-1 space-x-1 bg-gray-200 rounded-lg dark:bg-gray-800">
        <button
          type="button"
          class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3" :class="[useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
          :aria-label="t('billing-period')"
          @click="useBillingPeriod = true"
        >
          <BanknotesIcon class="w-4 h-4" />
          <span class="hidden sm:inline">{{ t('billing-period') }}</span>
        </button>
        <button
          type="button"
          class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3" :class="[!useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
          :aria-label="t('last-30-days')"
          @click="useBillingPeriod = false"
        >
          <CalendarDaysIcon class="w-4 h-4" />
          <span class="hidden sm:inline">{{ t('last-30-days') }}</span>
        </button>
      </div>

      <!-- Reload Button -->
      <RefreshButton
        size="md"
        variant="surface"
        icon-only
        :label="t('reload')"
        :loading="isCurrentScopeRefreshing || (isRefreshPolling && !isAutomaticCheck)"
        @click="handleReloadClick"
      />

      <!-- Usage Info Tooltip -->
      <div class="relative flex items-center group">
        <button
          type="button"
          class="d-btn d-btn-ghost d-btn-square [--size:2.75rem] h-11 min-h-11 w-11 rounded-lg border border-slate-200 bg-white text-slate-700 shadow-xs hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 dark:hover:text-white dark:focus-visible:ring-blue-400"
          :aria-label="t('info')"
        >
          <InformationInfo class="w-4 h-4" />
        </button>
        <div class="hidden absolute right-0 top-full z-10 p-4 text-sm text-gray-800 bg-white rounded-lg border border-gray-200 shadow-2xl translate-y-2 pointer-events-none dark:text-white dark:bg-gray-800 dark:border-gray-600 group-hover:block w-[min(320px,calc(100vw-32px))] group-focus-within:block">
          <div class="space-y-3">
            <div class="flex items-start space-x-2">
              <div class="w-2 h-2 mt-2 bg-green-500 rounded-full shrink-0" />
              <div>
                <div class="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  {{ t('last-run') }}
                </div>
                <div class="text-sm font-medium">
                  {{ lastRunDisplay }}
                </div>
              </div>
            </div>
            <div class="flex items-start space-x-2">
              <div class="w-2 h-2 mt-2 bg-blue-500 rounded-full shrink-0" />
              <div>
                <div class="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  {{ t('next-run') }}
                </div>
                <div class="text-sm font-medium">
                  {{ nextRunDisplay }}
                </div>
              </div>
            </div>
            <div class="pt-2 border-t border-gray-200 dark:border-gray-600">
              <div class="flex items-start space-x-2">
                <div class="w-2 h-2 mt-2 bg-purple-500 rounded-full shrink-0" />
                <div>
                  <div class="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    {{ t('billing-cycle') }}
                  </div>
                  <div class="text-sm font-medium">
                    {{ subscriptionAnchorStart }} {{ t('to') }} {{ subscriptionAnchorEnd }}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </PageHeader>

  <div
    v-if="!noData || isLoading"
    class="grid grid-cols-1 gap-6 mb-6 sm:grid-cols-12"
  >
    <UsageCard
      id="mau-stat" :limits="allLimits.mau" :colors="colors.cyan" :accumulated="useBillingPeriod && showCumulative"
      :data="mauData" :data-by-app="mauDataByApp" :app-names="appNames" :title="`${t('monthly-active')}`" :unit="t('units-users')"
      :use-billing-period="useBillingPeriod"
      :is-loading="isLoading"
      :is-refreshing="isRefreshing"
      :error-message="loadError ? t('error-loading-data') : undefined"
      :force-demo="forceDemo"
      :app-id="appId"
      class="col-span-full sm:col-span-6 xl:col-span-4"
    />
    <UsageCard
      :limits="storageLimits" :colors="colors.blue" :data="storageData" :data-by-app="storageDataByApp" :app-names="appNames" :accumulated="useBillingPeriod && showCumulative"
      :title="t('Storage')" :unit="t('units-gb-hours')"
      :use-billing-period="useBillingPeriod"
      :is-loading="isLoading"
      :is-refreshing="isRefreshing"
      :error-message="loadError ? t('error-loading-data') : undefined"
      :force-demo="forceDemo"
      :app-id="appId"
      class="col-span-full sm:col-span-6 xl:col-span-4"
    />
    <UsageCard
      :limits="{}" :colors="colors.orange" :data="bandwidthData" :data-by-app="bandwidthDataByApp" :app-names="appNames" :accumulated="useBillingPeriod && showCumulative"
      :title="t('Bandwidth')" :unit="t('units-gb')"
      :use-billing-period="useBillingPeriod"
      :is-loading="isLoading"
      :is-refreshing="isRefreshing"
      :error-message="loadError ? t('error-loading-data') : undefined"
      :force-demo="forceDemo"
      :app-id="appId"
      class="col-span-full sm:col-span-6 xl:col-span-4"
    />
    <BundleUploadsCard v-if="!appId" :use-billing-period="useBillingPeriod" :accumulated="useBillingPeriod && showCumulative" :reload-trigger="reloadTrigger" :force-demo="forceDemo" class="col-span-full sm:col-span-6 xl:col-span-4" />
    <UpdateStatsCard v-if="!appId" :use-billing-period="useBillingPeriod" :accumulated="useBillingPeriod && showCumulative" :reload-trigger="reloadTrigger" :force-demo="forceDemo" class="col-span-full sm:col-span-6 xl:col-span-4" />
    <DeploymentStatsCard v-if="!appId" :use-billing-period="useBillingPeriod" :accumulated="useBillingPeriod && showCumulative" :reload-trigger="reloadTrigger" :force-demo="forceDemo" class="col-span-full sm:col-span-6 xl:col-span-4" />
  </div>
</template>
