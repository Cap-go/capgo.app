<script setup lang="ts">
import type { ChartData, ChartOptions } from 'chart.js'
import type { UpdaterFailureCategory } from '~/services/statsActions'
import type { Database } from '~/types/database.types'
import type { PeriodDayOption } from '~/utils/periodDays'
import { useDark } from '@vueuse/core'
import { computed, ref, useId, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import AppPageNotFound from '~/components/dashboard/AppPageNotFound.vue'
import { Bar } from '~/components/dashboard/lazyCharts'
import PeriodDaySelector from '~/components/dashboard/PeriodDaySelector.vue'
import InfoPopover from '~/components/InfoPopover.vue'
import PageHeader from '~/components/PageHeader.vue'
import { usePeriodDaysQuery } from '~/composables/usePeriodDaysQuery'
import IconActivity from '~/icons/activity.svg?component'
import IconAlertTriangle from '~/icons/alert-triangle.svg?component'
import IconDownload from '~/icons/download.svg?component'
import IconExternalLink from '~/icons/external-link.svg?component'
import IconLayers from '~/icons/layers.svg?component'
import IconSmartphone from '~/icons/smartphone.svg?component'
import { invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { FunctionsHttpError } from '~/services/consoleClient'
import { formatLocalDateShort, formatLocalDateTime } from '~/services/date'
import { formatNumberValue } from '~/services/formatLocale'
import { actionToFilter, updaterFailureCategory, updaterFailureHelpKey, updaterInsightActions } from '~/services/statsActions'
import { useDisplayStore } from '~/stores/display'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

interface LogInsightSummary {
  total: number
  device_count: number
  action_count: number
}

interface LogInsightAction {
  action: string
  total: number
  device_count: number
  version_count: number
  first_seen: string | null
  last_seen: string | null
  latest_version_name: string
  latest_device_id: string
}

interface LogInsightDaily {
  date: string
  action: string
  total: number
}

interface LogInsightVersion {
  action: string
  version_name: string
  total: number
  device_count: number
  last_seen: string | null
}

interface LogInsightDevice {
  action: string
  device_id: string
  total: number
  version_name: string
  last_seen: string | null
}

interface LogInsightsResponse {
  summary: LogInsightSummary
  actions: LogInsightAction[]
  daily: LogInsightDaily[]
  versions: LogInsightVersion[]
  devices: LogInsightDevice[]
  period: {
    requested_days: PeriodDayOption
    start: string
    end: string
    labels: string[]
  }
}

const { t } = useI18n()
const isDark = useDark()
const route = useRoute('/app/[app].observe.errors')
const router = useRouter()
const capgo = useConsole()
const displayStore = useDisplayStore()

const id = ref('')
const lastPath = ref('')
const isLoading = ref(false)
const insightsLoading = ref(false)
const insightsFailed = ref(false)
const insightsErrorMessage = ref<string | null>(null)
const { days: selectedDays } = usePeriodDaysQuery()
const selectedVersionName = ref('')
const bundleNames = ref<string[]>([])
const versionFilterId = useId()
const app = ref<Database['public']['Tables']['apps']['Row']>()
const insights = ref<LogInsightsResponse | null>(null)
let latestInsightsRequest = 0
// Lists start at the top rows so the page fits one screen; "show all" expands.
const PREVIEW_ROWS = 5
const showAllActions = ref(false)
const showAllVersions = ref(false)
const showAllDevices = ref(false)

const failureCategories: UpdaterFailureCategory[] = ['rollback', 'bundle', 'device', 'setup']
const failureBadgeClass: Record<UpdaterFailureCategory, string> = {
  rollback: 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-200',
  bundle: 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200',
  device: 'border-slate-300 bg-slate-100 text-slate-600 dark:border-white/15 dark:bg-white/5 dark:text-slate-300',
  setup: 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-200',
}
const failureBarClass: Record<UpdaterFailureCategory, string> = {
  rollback: 'bg-rose-400 group-hover:bg-rose-500',
  bundle: 'bg-amber-400 group-hover:bg-amber-500',
  device: 'bg-slate-400 group-hover:bg-slate-500',
  setup: 'bg-sky-400 group-hover:bg-sky-500',
}

const appRouteSegment = computed(() => {
  const match = route.path.match(/^\/app\/([^/]+)/)
  return match ? match[1] : encodeURIComponent(id.value)
})
const totalErrors = computed(() => insights.value?.summary.total ?? 0)
const topAction = computed(() => insights.value?.actions[0] ?? null)
const topActionShare = computed(() => {
  if (!topAction.value || totalErrors.value <= 0)
    return 0
  return (topAction.value.total / totalErrors.value) * 100
})
const selectedPeriodLabel = computed(() => selectedDays.value === 1 ? t('last-one-day') : t('last-n-days', { days: selectedDays.value }))
const periodRangeLabel = computed(() => {
  const labels = insights.value?.period.labels ?? []
  const firstDay = labels[0]
  const lastDay = labels[labels.length - 1]
  if (!(firstDay && lastDay))
    return '-'
  return `${formatLocalDateShort(firstDay)} - ${formatLocalDateShort(lastDay)}`
})
const topPriorityMessage = computed(() => {
  if (!topAction.value)
    return t('top-priority-empty')
  return t('top-priority-help', {
    action: formatAction(topAction.value.action),
    count: formatCount(topAction.value.total),
    share: formatPercent(topActionShare.value),
  })
})
// Daily failures stacked by failure type, so the tooltip gives each day's
// count and what it was made of.
const failureChartColor: Record<UpdaterFailureCategory, string> = {
  rollback: '#fb7185',
  bundle: '#fbbf24',
  device: '#94a3b8',
  setup: '#38bdf8',
}
const dailyChartData = computed<ChartData<'bar'>>(() => {
  const labels = insights.value?.period.labels ?? []
  const indexByDate = new Map(labels.map((date, index) => [date, index]))
  const series = new Map<UpdaterFailureCategory, number[]>(failureCategories.map(category => [category, labels.map(() => 0)]))
  insights.value?.daily.forEach((row) => {
    const index = indexByDate.get(row.date)
    if (index === undefined)
      return
    series.get(updaterFailureCategory(row.action))![index] += row.total
  })
  return {
    labels: labels.map(date => formatLocalDateShort(date)),
    datasets: failureCategories
      .filter(category => series.get(category)!.some(value => value > 0))
      .map(category => ({
        label: t(`updater-failure-${category}`),
        data: series.get(category)!,
        backgroundColor: failureChartColor[category],
        borderRadius: 2,
        stack: 'failures',
      })),
  }
})
const dailyChartOptions = computed<ChartOptions<'bar'>>(() => {
  const tickColor = isDark.value ? '#94a3b8' : '#64748b'
  const gridColor = isDark.value ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.12)'
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: true, position: 'bottom', labels: { color: tickColor, boxWidth: 12 } },
      tooltip: {
        enabled: true,
        callbacks: {
          footer: items => `${t('errors-in-period')}: ${formatCount(items.reduce((sum, item) => sum + Number(item.raw ?? 0), 0))}`,
        },
      },
    },
    scales: {
      x: { stacked: true, grid: { display: false }, ticks: { color: tickColor, maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } },
      y: { stacked: true, beginAtZero: true, grid: { color: gridColor }, ticks: { color: tickColor, precision: 0 } },
    },
  }
})
const visibleActions = computed(() => {
  const actions = insights.value?.actions ?? []
  return showAllActions.value ? actions : actions.slice(0, PREVIEW_ROWS)
})
const visibleVersions = computed(() => {
  const versions = insights.value?.versions ?? []
  return showAllVersions.value ? versions : versions.slice(0, PREVIEW_ROWS)
})
const visibleDevices = computed(() => {
  const devices = insights.value?.devices ?? []
  return showAllDevices.value ? devices : devices.slice(0, PREVIEW_ROWS)
})

function formatAction(action: string) {
  const filterKey = actionToFilter[action]
  return filterKey ? t(filterKey) : action
}

function failureLabel(action: string) {
  return t(`updater-failure-${updaterFailureCategory(action)}`)
}

function failureHelp(action: string) {
  const key = updaterFailureHelpKey(action)
  return key ? t(key) : ''
}

const nativeLocation = computed(() => ({
  path: `/app/${appRouteSegment.value}/observe/native`,
  query: { days: String(selectedDays.value) },
}))

function openNative() {
  router.push(nativeLocation.value)
}

function formatCount(value: number | null | undefined) {
  return formatNumberValue(Math.round(value ?? 0))
}

function formatPercent(value: number | null | undefined) {
  return `${formatNumberValue(value ?? 0, { maximumFractionDigits: 1 })}%`
}

function formatLastSeen(value: string | null | undefined) {
  return value ? formatLocalDateTime(value) : '-'
}

function ensureBundleName(name: string) {
  if (name && !bundleNames.value.includes(name))
    bundleNames.value = [name, ...bundleNames.value]
}

async function loadBundleNames() {
  if (!id.value)
    return

  const appId = id.value
  const { data, error } = await capgo
    .from('app_versions')
    .select('name')
    .eq('app_id', appId)
    .eq('deleted', false)
    .order('created_at', { ascending: false })
    .limit(200)

  if (appId !== id.value)
    return

  if (error || !data) {
    bundleNames.value = selectedVersionName.value ? [selectedVersionName.value] : []
    return
  }

  bundleNames.value = [...new Set(data.map(row => row.name).filter(Boolean))]
  ensureBundleName(selectedVersionName.value)
}

async function loadAppInfo() {
  try {
    const { data: dataApp } = await capgo
      .from('apps')
      .select()
      .eq('app_id', id.value)
      .single()
    app.value = dataApp || app.value
  }
  catch (error) {
    console.error(error)
  }
}

interface RetryInfo {
  retryAfterSeconds?: unknown
  rateLimitResetAt?: unknown
}

async function getInsightsRetrySeconds(response: Response): Promise<number> {
  const body = await response.clone().json().catch(() => null) as (RetryInfo & { moreInfo?: RetryInfo }) | null
  const seconds = body?.moreInfo?.retryAfterSeconds ?? body?.retryAfterSeconds
  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0)
    return Math.ceil(seconds)

  const header = response.headers.get('retry-after')?.trim()
  if (header) {
    const delay = Number(header)
    if (/^\d+$/.test(header) && Number.isSafeInteger(delay) && delay > 0)
      return delay
    const deadline = new Date(header)
    const remaining = deadline.getTime() - Date.now()
    if (remaining > 0 && deadline.toUTCString() === header)
      return Math.ceil(remaining / 1000)
  }

  const reset = body?.moreInfo?.rateLimitResetAt ?? body?.rateLimitResetAt
  const resetMs = typeof reset === 'string' ? Date.parse(reset) : reset
  if (typeof resetMs === 'number' && Number.isFinite(resetMs))
    return Math.max(1, Math.ceil((resetMs - Date.now()) / 1000))
  return 0
}

async function formatInsightsError(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError && error.context instanceof Response && error.context.status === 429) {
    const retrySeconds = await getInsightsRetrySeconds(error.context)
    if (retrySeconds >= 60) {
      return t('failed-to-fetch-log-insights-rate-limited-minutes', { minutes: Math.ceil(retrySeconds / 60) })
    }
    if (retrySeconds > 0) {
      return t('failed-to-fetch-log-insights-rate-limited-seconds', { seconds: retrySeconds })
    }
    return t('failed-to-fetch-log-insights-rate-limited')
  }
  return t('failed-to-fetch-log-insights')
}

async function fetchInsights() {
  if (!id.value)
    return

  const requestId = ++latestInsightsRequest
  insightsLoading.value = true
  try {
    const { data: sessionData } = await capgo.auth.getSession()
    if (!sessionData.session) {
      if (requestId === latestInsightsRequest)
        toast.error(t('not-authenticated'))
      return
    }

    const { data: payload, error } = await invokeCapgoApi<LogInsightsResponse>('/private/stats/insights', {
      method: 'POST',
      client: capgo,
      retries: 0,
      headers: {
        authorization: `Bearer ${sessionData.session.access_token}`,
      },
      body: {
        appId: id.value,
        days: selectedDays.value,
        actions: updaterInsightActions,
        ...(selectedVersionName.value ? { versionName: selectedVersionName.value } : {}),
      },
    })

    if (requestId !== latestInsightsRequest)
      return

    if (error || !payload) {
      const message = await formatInsightsError(error)
      if (requestId !== latestInsightsRequest)
        return
      insights.value = null
      insightsFailed.value = true
      insightsErrorMessage.value = message
      console.error('Failed to fetch log insights:', error)
      toast.error(message)
      return
    }

    insightsFailed.value = false
    insightsErrorMessage.value = null
    insights.value = payload
  }
  catch (error) {
    if (requestId !== latestInsightsRequest)
      return
    const message = await formatInsightsError(error)
    if (requestId !== latestInsightsRequest)
      return
    insights.value = null
    insightsFailed.value = true
    insightsErrorMessage.value = message
    console.error(error)
    toast.error(message)
  }
  finally {
    if (requestId === latestInsightsRequest)
      insightsLoading.value = false
  }
}

async function refreshData() {
  isLoading.value = true
  try {
    await Promise.all([loadAppInfo(), loadBundleNames()])
    await fetchInsights()
  }
  catch (error) {
    console.error(error)
  }
  isLoading.value = false
}

async function applyVersionFilter(name: string) {
  if (selectedVersionName.value === name)
    return
  ensureBundleName(name)
  selectedVersionName.value = name
  const query = { ...route.query }
  if (name)
    query.version = name
  else
    delete query.version
  await router.replace({ query })
}

function onVersionSelectChange(event: Event) {
  void applyVersionFilter((event.target as HTMLSelectElement).value)
}

function logQuery(action?: string) {
  const period = insights.value?.period
  return {
    ...(period ? { start: period.start, end: period.end } : {}),
    ...(action ? { action } : {}),
  }
}

function logsLocation(action?: string) {
  return { path: `/app/${appRouteSegment.value}/observe/logs`, query: logQuery(action) }
}

function openLogs(action?: string) {
  router.push(logsLocation(action))
}

function deviceLogsLocation(device: LogInsightDevice) {
  return { path: `/app/${appRouteSegment.value}/device/${device.device_id}/logs`, query: logQuery(device.action) }
}

function openDeviceLogs(device: LogInsightDevice) {
  router.push(deviceLogsLocation(device))
}

watchEffect(async () => {
  if (route.params.app && lastPath.value !== route.path) {
    lastPath.value = route.path
    id.value = route.params.app as string
    selectedVersionName.value = typeof route.query.version === 'string' ? route.query.version : ''
    await refreshData()
    displayStore.NavTitle = ''
    displayStore.defaultBack = '/apps'
  }
})

watch(() => [
  selectedDays.value,
  typeof route.query.version === 'string' ? route.query.version : '',
] as const, async ([, version], previous) => {
  if (!id.value || !previous)
    return
  if (selectedVersionName.value !== version) {
    ensureBundleName(version)
    selectedVersionName.value = version
  }
  await fetchInsights()
})
</script>

<template>
  <div>
    <PageLoader v-if="isLoading" />
    <div v-else-if="app" class="w-full h-full px-4 pt-4 mx-auto mb-8 sm:px-6 lg:px-8 max-w-9xl max-h-fit">
      <div class="flex flex-col gap-5">
        <PageHeader :title="t('observe-tab-errors')" :help="t('updater-failure-types-help')" docs-url="https://capgo.app/docs/webapp/log-insights/">
          <p
            class="mt-1 text-sm text-slate-500 dark:text-slate-400"
            data-testid="observe-period-labels"
            :data-count="insights?.period.labels.length ?? 0"
            :title="t('log-insights-period-help')"
          >
            {{ selectedPeriodLabel }} · {{ periodRangeLabel }}
          </p>
          <template #actions>
            <div class="min-w-0">
              <label :for="versionFilterId" class="sr-only">{{ t('version') }}</label>
              <select
                :id="versionFilterId"
                class="d-select d-select-bordered [--size:2.75rem] h-11 min-h-11 w-full max-w-44 [field-sizing:content] rounded-lg py-0 text-xs font-medium sm:w-auto"
                :value="selectedVersionName"
                data-test="observe-updater-version-filter"
                @change="onVersionSelectChange"
              >
                <option value="">
                  {{ t('all-versions') }}
                </option>
                <option v-for="name in bundleNames" :key="name" :value="name">
                  {{ name }}
                </option>
              </select>
            </div>
            <PeriodDaySelector v-model="selectedDays" />
            <a
              :href="resolveRouterHref(router, logsLocation(topAction?.action))"
              class="d-btn d-btn-ghost [--size:2.75rem] h-11 min-h-11 gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 shadow-xs hover:bg-slate-50 hover:text-slate-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 dark:hover:text-white shrink-0"
              @click="handleNavigationClick($event, () => openLogs(topAction?.action))"
            >
              <IconExternalLink class="w-4 h-4" />
              {{ topAction ? t('view-action-logs') : t('view-logs') }}
            </a>
          </template>
        </PageHeader>

        <div class="grid grid-cols-2 gap-4 xl:grid-cols-4" data-testid="observe-updater-summary">
          <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
            <div class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
              <IconDownload class="w-4 h-4 shrink-0" />
              {{ t('errors-in-period') }}
            </div>
            <div
              class="mt-2 text-2xl font-semibold"
              :class="insightsFailed ? 'text-slate-400 dark:text-slate-500' : totalErrors > 0 ? 'text-slate-900 dark:text-white' : 'text-emerald-600 dark:text-emerald-400'"
            >
              {{ insightsFailed ? '-' : formatCount(totalErrors) }}
            </div>
          </div>
          <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
            <div class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
              <IconSmartphone class="w-4 h-4 shrink-0" />
              {{ t('affected-devices') }}
            </div>
            <div
              class="mt-2 text-2xl font-semibold"
              :class="insightsFailed ? 'text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-white'"
            >
              {{ insightsFailed ? '-' : formatCount(insights?.summary.device_count) }}
            </div>
          </div>
          <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
            <div class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
              <IconLayers class="w-4 h-4 shrink-0" />
              {{ t('action-count') }}
            </div>
            <div
              class="mt-2 text-2xl font-semibold"
              :class="insightsFailed ? 'text-slate-400 dark:text-slate-500' : 'text-slate-900 dark:text-white'"
            >
              {{ insightsFailed ? '-' : formatCount(insights?.summary.action_count) }}
            </div>
          </div>
          <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10" :title="topPriorityMessage">
            <div class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
              <IconAlertTriangle v-if="topAction" class="w-4 h-4 text-amber-500 shrink-0" />
              <IconActivity v-else class="w-4 h-4 shrink-0" />
              {{ t('top-priority') }}
            </div>
            <div class="mt-2 text-2xl font-semibold truncate text-slate-900 dark:text-white">
              {{ topAction ? formatAction(topAction.action) : '-' }}
            </div>
            <div v-if="topAction" class="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {{ t('error-share', { share: formatPercent(topActionShare) }) }}
            </div>
          </div>
        </div>

        <div v-if="insightsLoading" class="flex items-center justify-center h-64 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
          <Spinner size="w-12 h-12" />
        </div>

        <div v-else-if="insightsFailed" role="alert" class="flex flex-col items-center justify-center gap-3 h-48 px-4 text-center bg-white border rounded-xl shadow-sm text-slate-600 dark:bg-slate-800/60 dark:text-slate-300 border-rose-200 dark:border-rose-900/60">
          <IconAlertTriangle class="w-9 h-9 text-rose-500" />
          <p class="font-medium text-slate-900 dark:text-white">
            {{ insightsErrorMessage || t('failed-to-fetch-log-insights') }}
          </p>
          <button type="button" class="d-btn d-btn-sm d-btn-primary" @click="fetchInsights">
            {{ t('retry') }}
          </button>
        </div>

        <div v-else-if="!insights || totalErrors === 0" class="flex flex-col items-center justify-center h-48 bg-white border rounded-xl shadow-sm text-slate-500 dark:bg-slate-800/60 dark:text-slate-400 border-slate-200 dark:border-white/10">
          <IconActivity class="w-10 h-10 mb-2" />
          <p>{{ t('no-log-insights') }}</p>
          <p class="mt-1 text-sm">
            {{ t('no-log-insights-help') }}
          </p>
        </div>

        <template v-else>
          <div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
            <section class="p-5 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
              <PageHeader size="section" :title="t('error-categories')" class="mb-4">
                <template #badges>
                  <InfoPopover :label="t('updater-failures-note-title')">
                    <div data-testid="observe-updater-failures-note">
                      <div class="font-semibold text-slate-900 dark:text-slate-100">
                        {{ t('updater-failures-note-title') }}
                      </div>
                      <p class="mt-1 text-slate-600 dark:text-slate-300">
                        {{ t('updater-failures-note-body') }}
                      </p>
                      <ul class="flex flex-col gap-2 mt-3">
                        <li v-for="category in failureCategories" :key="category" class="flex items-center gap-2">
                          <span class="px-1.5 py-0.5 text-[11px] font-medium rounded border shrink-0" :class="failureBadgeClass[category]">{{ t(`updater-failure-${category}`) }}</span>
                          <span class="text-xs text-slate-600 dark:text-slate-400">{{ t(`updater-failures-note-${category}`) }}</span>
                        </li>
                      </ul>
                      <p class="mt-3 text-xs text-slate-600 dark:text-slate-400">
                        {{ t('updater-failures-note-native') }}
                        <a
                          :href="resolveRouterHref(router, nativeLocation)"
                          class="ml-1 underline text-sky-700 underline-offset-2 hover:text-sky-800 dark:text-sky-300 dark:hover:text-sky-200"
                          data-testid="observe-updater-open-native"
                          @click="handleNavigationClick($event, openNative)"
                        >
                          {{ t('updater-failures-note-native-link') }}
                        </a>
                      </p>
                    </div>
                  </InfoPopover>
                </template>
              </PageHeader>
              <div class="space-y-3">
                <a
                  v-for="action in visibleActions"
                  :key="action.action"
                  :href="resolveRouterHref(router, logsLocation(action.action))"
                  class="block w-full text-left group"
                  :title="[failureHelp(action.action), `${t('version-count')}: ${formatCount(action.version_count)}`, `${t('last-seen')}: ${formatLastSeen(action.last_seen)}`].filter(Boolean).join('\n')"
                  @click="handleNavigationClick($event, () => openLogs(action.action))"
                >
                  <div class="flex items-center justify-between gap-3 text-sm">
                    <span class="flex items-center min-w-0 gap-2">
                      <span class="font-medium truncate text-slate-800 dark:text-slate-100">{{ formatAction(action.action) }}</span>
                      <span class="px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap rounded border shrink-0" :class="failureBadgeClass[updaterFailureCategory(action.action)]">
                        {{ failureLabel(action.action) }}
                      </span>
                    </span>
                    <span class="text-xs text-slate-500 dark:text-slate-400 shrink-0">
                      <span class="text-sm font-medium text-slate-700 dark:text-slate-200">{{ formatCount(action.total) }}</span>
                      · {{ t('affected-devices-count', { count: formatCount(action.device_count) }) }}
                    </span>
                  </div>
                  <div class="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                    <div class="h-full transition-[width] duration-300 ease-out rounded-full" :class="failureBarClass[updaterFailureCategory(action.action)]" :style="`width: ${Math.max(4, (action.total / totalErrors) * 100)}%`" />
                  </div>
                </a>
              </div>
              <button
                v-if="insights.actions.length > PREVIEW_ROWS"
                type="button"
                class="mt-3 text-xs font-medium text-azure-600 hover:underline dark:text-azure-300"
                @click="showAllActions = !showAllActions"
              >
                {{ showAllActions ? t('show-less') : t('show-all-count', { count: insights.actions.length }) }}
              </button>
            </section>

            <section class="flex flex-col p-5 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
              <PageHeader size="section" :title="t('daily-error-trend')" class="mb-4" />
              <div class="relative flex-1 min-h-56" data-testid="observe-daily-failures-chart">
                <Bar :data="dailyChartData" :options="dailyChartOptions" />
              </div>
            </section>
          </div>

          <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <section class="p-5 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
              <PageHeader size="section" :title="t('top-error-versions')" class="mb-4" />
              <div class="overflow-x-auto">
                <table class="min-w-full text-sm">
                  <thead class="text-[11px] font-semibold tracking-wider uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
                    <tr>
                      <th class="px-0 py-2 font-medium text-left">
                        {{ t('version') }}
                      </th>
                      <th class="px-3 py-2 font-medium text-left">
                        {{ t('action') }}
                      </th>
                      <th class="px-3 py-2 font-medium text-right">
                        {{ t('events') }}
                      </th>
                      <th class="px-0 py-2 font-medium text-right">
                        {{ t('devices') }}
                      </th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-100 dark:divide-white/5">
                    <tr
                      v-for="version in visibleVersions"
                      :key="`${version.action}-${version.version_name}`"
                      :class="selectedVersionName === version.version_name ? 'bg-azure-50/70 dark:bg-azure-400/5' : ''"
                    >
                      <td class="px-0 py-2 font-medium text-slate-900 dark:text-white">
                        <button
                          type="button"
                          class="text-left hover:text-azure-600 focus:outline-hidden focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-azure-500 dark:hover:text-azure-300"
                          :aria-pressed="selectedVersionName === version.version_name"
                          @click="applyVersionFilter(selectedVersionName === version.version_name ? '' : version.version_name)"
                        >
                          {{ version.version_name }}
                        </button>
                      </td>
                      <td class="px-3 py-2 text-slate-600 dark:text-slate-300">
                        {{ formatAction(version.action) }}
                      </td>
                      <td class="px-3 py-2 text-right text-slate-600 dark:text-slate-300">
                        {{ formatCount(version.total) }}
                      </td>
                      <td class="px-0 py-2 text-right text-slate-600 dark:text-slate-300">
                        {{ formatCount(version.device_count) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <button
                v-if="insights.versions.length > PREVIEW_ROWS"
                type="button"
                class="mt-3 text-xs font-medium text-azure-600 hover:underline dark:text-azure-300"
                @click="showAllVersions = !showAllVersions"
              >
                {{ showAllVersions ? t('show-less') : t('show-all-count', { count: insights.versions.length }) }}
              </button>
            </section>

            <section class="p-5 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
              <PageHeader size="section" :title="t('top-error-devices')" class="mb-4" />
              <div class="space-y-2">
                <a
                  v-for="device in visibleDevices"
                  :key="`${device.action}-${device.device_id}`"
                  :href="resolveRouterHref(router, deviceLogsLocation(device))"
                  class="flex items-center justify-between w-full gap-3 px-3 py-2 text-left border rounded-md border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700/40"
                  @click="handleNavigationClick($event, () => openDeviceLogs(device))"
                >
                  <div class="min-w-0">
                    <div class="text-sm font-medium truncate text-slate-900 dark:text-white">
                      {{ device.device_id }}
                    </div>
                    <div class="text-xs truncate text-slate-500 dark:text-slate-400">
                      {{ formatAction(device.action) }} · {{ device.version_name }} · {{ formatLastSeen(device.last_seen) }}
                    </div>
                  </div>
                  <div class="text-sm font-semibold text-slate-700 dark:text-slate-200 shrink-0">
                    {{ formatCount(device.total) }}
                  </div>
                </a>
              </div>
              <button
                v-if="insights.devices.length > PREVIEW_ROWS"
                type="button"
                class="mt-3 text-xs font-medium text-azure-600 hover:underline dark:text-azure-300"
                @click="showAllDevices = !showAllDevices"
              >
                {{ showAllDevices ? t('show-less') : t('show-all-count', { count: insights.devices.length }) }}
              </button>
            </section>
          </div>
        </template>
      </div>
    </div>
    <AppPageNotFound v-else />
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
