<script setup lang="ts">
import type { SimulatorSummary } from '../../services/simulatorSessions'
import type { SimulatorRow } from './SimulatorSessionTable.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import Spinner from '~/components/Spinner.vue'
import IconPlay from '~/icons/play.svg?component'
import { getConsoleApiHost, useConsole } from '../../services/console'
import { applySimulatorList, forgetSimulator, noteSimulatorStartError, rememberSimulator, runningSimulators, sessionRemainsAfterLookup, simulatorConfigured, simulatorEpoch } from '../../services/simulatorSessions'
import SimulatorSessionTable from './SimulatorSessionTable.vue'

const props = defineProps<{ appId: string }>()
const { t } = useI18n()
const capgo = useConsole()
const pending = ref<'ios' | 'android' | ''>('')
const stoppingId = ref('')
const sessions = computed(() => runningSimulators(props.appId))
const recent = ref<SimulatorSummary[]>([])
const limits = ref({ idle: 5, max: 40 })
const error = ref('')
// Sessions stopped from this card: the list may still report them running for a while.
const stoppedHere = new Set<string>()
// While a simulator runs, check every 30 seconds: one that stopped by itself leaves the list.
const REFRESH_MS = 30_000
let timer: ReturnType<typeof setInterval> | undefined
// Only the latest list request may update the card: an older answer can still say running.
let listRequest = 0
let unmounted = false

const listing = ref(true)
const search = ref('')

// Every listed session, plus any this tab started that the (cached) list does not show yet.
const rows = computed<SimulatorRow[]>(() => {
  const running = new Map(sessions.value.map(session => [session.id, session.url]))
  // A listed session can lack its URL while this tab still knows it from the start answer.
  const listed: SimulatorRow[] = recent.value.map(item => ({ ...item, url: item.url || running.get(item.id) || null, running: running.has(item.id) }))
  const unlisted: SimulatorRow[] = sessions.value
    .filter(session => !recent.value.some(item => item.id === session.id))
    .map(session => ({ id: session.id, platform: '' as SimulatorSummary['platform'], status: 'in-progress', url: session.url, started_at: null, finished_at: null, build_time_seconds: null, billable_seconds: null, running: true }))
  return [...unlisted, ...listed]
})

async function sessionToken() {
  const { data } = await capgo.auth.getSession()
  const token = data.session?.access_token
  if (!token)
    throw new Error(t('simulator-sign-in'))
  return token
}

async function loadSessions() {
  const appId = props.appId
  const epoch = simulatorEpoch()
  const request = ++listRequest
  try {
    const response = await fetch(`${getConsoleApiHost()}/private/simulator/?app_id=${encodeURIComponent(appId)}`, {
      headers: { authorization: `Bearer ${await sessionToken()}` },
    })
    if (!response.ok)
      return false
    const payload = await response.json() as { data?: SimulatorSummary[], idle_minutes?: number, max_minutes?: number, configured?: boolean }
    if (unmounted || request !== listRequest || epoch !== simulatorEpoch() || appId !== props.appId || !Array.isArray(payload.data))
      return false
    recent.value = payload.data
    if (typeof payload.configured === 'boolean')
      simulatorConfigured.value = payload.configured
    limits.value = { idle: payload.idle_minutes ?? limits.value.idle, max: payload.max_minutes ?? limits.value.max }
    applySimulatorList(appId, payload.data, epoch, stoppedHere)
    return true
  }
  catch {
    return false
  }
}

// Sessions this tab started that the list does not include: ask for each one.
async function refreshSessions(listed: boolean) {
  const appId = props.appId
  const known = runningSimulators(appId).filter(session => !listed || !recent.value.some(item => item.id === session.id))
  await Promise.all(known.map(async (session) => {
    const remains = await sessionRemainsAfterLookup(async () => {
      const response = await fetch(`${getConsoleApiHost()}/private/simulator/${session.id}?app_id=${encodeURIComponent(appId)}`, {
        headers: { authorization: `Bearer ${await sessionToken()}` },
      })
      if (!response.ok)
        return { httpStatus: response.status }
      const payload = await response.json() as { data?: { status?: string } }
      return { httpStatus: response.status, sessionStatus: payload.data?.status }
    })
    if (!remains)
      forgetSimulator(appId, session.id)
  }))
}

async function refresh() {
  try {
    await refreshSessions(await loadSessions())
  }
  finally {
    listing.value = false
  }
}

// A session stopped here that the (cached) list still shows running: its build time is not listed yet.
function awaitingSummary() {
  return recent.value.some(item => item.status === 'in-progress' && stoppedHere.has(item.id))
}

function shouldRefresh() {
  return document.visibilityState === 'visible' && (sessions.value.length > 0 || awaitingSummary())
}

function onVisible() {
  if (shouldRefresh())
    void refresh()
}

onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    if (shouldRefresh())
      void refresh()
  }, REFRESH_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onBeforeUnmount(() => {
  unmounted = true
  listRequest++
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})

async function start(platform: 'ios' | 'android') {
  const appId = props.appId
  const epoch = simulatorEpoch()
  error.value = ''
  pending.value = platform
  try {
    const response = await fetch(`${getConsoleApiHost()}/private/simulator/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${await sessionToken()}`,
      },
      body: JSON.stringify({ app_id: appId, platform }),
    })
    const payload = await response.json().catch(() => undefined) as { data?: { id?: string, url?: string }, message?: string, error?: string } | undefined
    if (!response.ok) {
      // A missing simulator host is explained by the hint that replaces the start buttons.
      if (noteSimulatorStartError(payload)) {
        // A list sent before this refusal must not bring the start buttons back.
        listRequest++
        return
      }
      throw new Error(payload?.message || payload?.error || t('simulator-did-not-start'))
    }
    const id = payload?.data?.id
    if (id)
      rememberSimulator(appId, { id, url: payload.data?.url || '' }, epoch)
    if (!unmounted && appId === props.appId)
      void loadSessions()
  }
  catch (cause) {
    if (!unmounted && appId === props.appId)
      error.value = cause instanceof Error ? cause.message : t('simulator-did-not-start')
  }
  finally {
    if (!unmounted)
      pending.value = ''
  }
}

async function stop(id: string) {
  const appId = props.appId
  error.value = ''
  stoppingId.value = id
  try {
    const response = await fetch(`${getConsoleApiHost()}/private/simulator/${id}/stop`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${await sessionToken()}`,
      },
      body: JSON.stringify({ app_id: appId }),
    })
    const payload = await response.json().catch(() => undefined) as { message?: string, error?: string } | undefined
    if (!response.ok)
      throw new Error(payload?.message || payload?.error || t('simulator-did-not-stop'))
    stoppedHere.add(id)
    forgetSimulator(appId, id)
    if (!unmounted && appId === props.appId)
      void loadSessions()
  }
  catch (cause) {
    if (!unmounted && appId === props.appId)
      error.value = cause instanceof Error ? cause.message : t('simulator-did-not-stop')
  }
  finally {
    if (!unmounted)
      stoppingId.value = ''
  }
}
</script>

<template>
  <div data-simulator-card class="space-y-4">
    <div class="space-y-1 text-sm">
      <p class="text-slate-600 dark:text-slate-300">
        {{ t('simulator-slot-minutes') }}
      </p>
      <p class="font-medium text-amber-700 dark:text-amber-300">
        {{ t('simulator-auto-stop', { idle: limits.idle, max: limits.max }) }}
      </p>
      <p v-if="simulatorConfigured === false" class="pt-1 text-slate-600 dark:text-slate-300" data-test="simulator-not-configured">
        {{ t('simulator-not-configured-hint') }}
      </p>
      <p v-if="error" class="pt-1 text-red-600 dark:text-red-400">
        {{ error }}
      </p>
    </div>
    <div class="flex overflow-hidden flex-col bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10" data-test="simulator-table">
      <SimulatorSessionTable
        v-model:search="search"
        :rows="rows"
        :is-loading="listing"
        :busy="pending !== '' || stoppingId !== ''"
        :stopping-id="stoppingId"
        @stop="stop"
        @reload="refresh"
      >
        <template v-if="simulatorConfigured !== false" #toolbar-actions>
          <button
            type="button"
            class="d-btn d-btn-primary [--size:2.25rem] h-9 min-h-9 gap-2 px-3 text-sm font-semibold rounded-lg"
            :disabled="pending !== '' || stoppingId !== ''"
            @click="start('ios')"
          >
            <Spinner v-if="pending === 'ios'" size="w-4 h-4" color="fill-white text-white/30" />
            <IconPlay v-else class="w-4 h-4" aria-hidden="true" />
            <span>{{ pending === 'ios' ? t('simulator-starting') : t('start-ios-simulator') }}</span>
          </button>
          <button
            type="button"
            class="d-btn d-btn-primary [--size:2.25rem] h-9 min-h-9 gap-2 px-3 text-sm font-semibold rounded-lg"
            :disabled="pending !== '' || stoppingId !== ''"
            @click="start('android')"
          >
            <Spinner v-if="pending === 'android'" size="w-4 h-4" color="fill-white text-white/30" />
            <IconPlay v-else class="w-4 h-4" aria-hidden="true" />
            <span>{{ pending === 'android' ? t('simulator-starting') : t('start-android-simulator') }}</span>
          </button>
        </template>
      </SimulatorSessionTable>
    </div>
  </div>
</template>
