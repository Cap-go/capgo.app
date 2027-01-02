<script setup lang="ts">
import type { SimulatorSummary } from '../../services/simulatorSessions'
import type { SimulatorRow } from './SimulatorSessionTable.vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import Spinner from '~/components/Spinner.vue'
import IconPlay from '~/icons/play.svg?component'
import { openNativeSimulator, simulatorViewer } from '~/services/simulatorViewer'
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
const BACKUP_DELAY_MS = 4_000
let timer: ReturnType<typeof setInterval> | undefined
// Only the latest list request may update the card: an older answer can still say running.
let unmounted = false
let activeRead: SessionRead | undefined
let needsReplacement = false
let retry: ReturnType<typeof setTimeout> | undefined

function cancelRead() {
  clearTimeout(retry)
  retry = undefined
  activeRead?.controller.abort()
  activeRead = undefined
}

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

function createRead(listOnly: boolean) {
  const appId = props.appId
  const epoch = simulatorEpoch()
  const controller = new AbortController()
  const current = () => !unmounted && !controller.signal.aborted && appId === props.appId && epoch === simulatorEpoch()
  async function get(id = '') {
    const token = await sessionToken()
    if (!current())
      throw new Error('Simulator refresh superseded')
    return fetch(`${getConsoleApiHost()}/private/simulator/${id}?app_id=${encodeURIComponent(appId)}`, {
      signal: controller.signal,
      headers: { authorization: `Bearer ${token}` },
    })
  }
  return {
    appId,
    epoch,
    controller,
    current,
    get,
    listOnly,
    hadSessions: sessions.value.length > 0,
    started: Date.now(),
    pending: 0,
    accepted: false,
    details: false,
    retried: false,
    listNetworkFailed: false,
  }
}

type SessionRead = ReturnType<typeof createRead>

function isRetryableListFailure(cause: unknown) {
  if (cause instanceof TypeError)
    return true
  return cause instanceof Error && cause.name === 'AbortError'
}

async function loadSessions(read: SessionRead) {
  const { appId, epoch, current, get } = read
  try {
    const response = await get()
    if (!response.ok)
      return false
    const payload = await response.json() as { data?: SimulatorSummary[], idle_minutes?: number, max_minutes?: number, configured?: boolean }
    if (!current() || read.accepted || !Array.isArray(payload.data))
      return false
    read.accepted = true
    recent.value = payload.data
    if (typeof payload.configured === 'boolean')
      simulatorConfigured.value = payload.configured
    limits.value = { idle: payload.idle_minutes ?? limits.value.idle, max: payload.max_minutes ?? limits.value.max }
    applySimulatorList(appId, payload.data, epoch, stoppedHere)
    return true
  }
  catch (cause) {
    // A dropped list that already failed should not wait out the slow-request grace.
    if (read.current() && isRetryableListFailure(cause))
      read.listNetworkFailed = true
    return false
  }
}

function armDeadline(read: SessionRead, delay: number) {
  clearTimeout(retry)
  retry = setTimeout(() => {
    retry = undefined
    if (read.current() && shouldRefresh())
      refresh()
  }, delay)
}

// Sessions this tab started that the list does not include: ask for each one.
async function refreshSessions(read: SessionRead, listed: boolean) {
  const { appId, current, get } = read
  // The viewer already polls its own session and tolerates replica lag after launch.
  const known = runningSimulators(appId).filter(session =>
    session.id !== simulatorViewer.value?.id && (!listed || !recent.value.some(item => item.id === session.id)))
  if (!known.length)
    return
  // The list may have used its entire grace period. Give details their own.
  read.details = true
  armDeadline(read, REFRESH_MS + BACKUP_DELAY_MS)
  await Promise.all(known.map(async (session) => {
    const remains = await sessionRemainsAfterLookup(async () => {
      const response = await get(session.id)
      if (!response.ok)
        return { httpStatus: response.status }
      const payload = await response.json() as { data?: { status?: string } }
      return { httpStatus: response.status, sessionStatus: payload.data?.status }
    })
    // The viewer may have opened while this request was pending.
    if (!remains && current() && session.id !== simulatorViewer.value?.id)
      forgetSimulator(appId, session.id)
  }))
}

async function runRead(read: SessionRead) {
  read.pending++
  const listed = await loadSessions(read)
  read.pending--
  // A still-pending original keeps the 4s grace. An immediate network/abort
  // failure starts the one backup at once, including before any foreground event.
  if (read.current() && !listed && read.listNetworkFailed && !read.retried) {
    read.retried = true
    read.listNetworkFailed = false
    clearTimeout(retry)
    retry = undefined
    void runRead(read)
    const remaining = REFRESH_MS - (Date.now() - read.started)
    armDeadline(read, Math.max(0, remaining) + BACKUP_DELAY_MS)
    return
  }
  // Only the first valid list reconciles sessions. Fall back to detail lookups
  // only when all attempts failed and this refresh still owns the card.
  if (read.current() && !listed && (read.accepted || read.pending > 0))
    return
  try {
    if (read.current() && !read.listOnly)
      await refreshSessions(read, listed)
  }
  finally {
    if (activeRead === read) {
      needsReplacement = !read.current()
      cancelRead()
      listing.value = false
    }
  }
}

function refresh(listOnly = false) {
  cancelRead()
  needsReplacement = false
  activeRead = createRead(listOnly)
  void runRead(activeRead)
}

// A session stopped here that the (cached) list still shows running: its build time is not listed yet.
function awaitingSummary() {
  return recent.value.some(item => item.status === 'in-progress' && stoppedHere.has(item.id))
}

function shouldRefresh() {
  return document.visibilityState === 'visible' && (needsReplacement || activeRead !== undefined || listing.value || sessions.value.length > 0 || awaitingSummary())
}

function onVisible() {
  if (!shouldRefresh())
    return
  const read = activeRead
  if (!read?.current() || (!read.details && !read.hadSessions && sessions.value.length)) {
    refresh()
    return
  }
  // Neither polling nor foreground bursts may move an outstanding deadline.
  if (retry !== undefined)
    return
  if (read.details || read.retried || !read.pending) {
    if (Date.now() - read.started >= REFRESH_MS)
      refresh()
    return
  }
  // Keep the original request eligible if the backup stalls or fails.
  retry = setTimeout(() => {
    retry = undefined
    if (read.current() && read.pending && shouldRefresh()) {
      read.retried = true
      void runRead(read)
      // Bound the pair at one poll plus grace. A late backup still gets
      // its own grace period before both requests can be retired.
      const remaining = REFRESH_MS - (Date.now() - read.started)
      armDeadline(read, Math.max(0, remaining) + BACKUP_DELAY_MS)
    }
  }, BACKUP_DELAY_MS)
}

onMounted(() => {
  refresh()
  timer = setInterval(onVisible, REFRESH_MS)
  document.addEventListener('visibilitychange', onVisible)
})

onBeforeUnmount(() => {
  unmounted = true
  cancelRead()
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})

function handleStartedSession(appId: string, epoch: number, session?: { id?: string, url?: string }) {
  const { id, url = '' } = session ?? {}
  if (id)
    rememberSimulator(appId, { id, url }, epoch)
  if (unmounted || appId !== props.appId)
    return
  if (id && url)
    openNativeSimulator(appId, id, url)
  refresh(true)
}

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
    if (epoch !== simulatorEpoch())
      return
    if (!response.ok) {
      // A missing simulator host is explained by the hint that replaces the start buttons.
      if (noteSimulatorStartError(payload)) {
        // A list sent before this refusal must not bring the start buttons back.
        cancelRead()
        listing.value = false
        return
      }
      throw new Error(payload?.message || payload?.error || t('simulator-did-not-start'))
    }
    handleStartedSession(appId, epoch, payload?.data)
  }
  catch (cause) {
    if (!unmounted && appId === props.appId && epoch === simulatorEpoch())
      error.value = cause instanceof Error ? cause.message : t('simulator-did-not-start')
  }
  finally {
    if (!unmounted)
      pending.value = ''
  }
}

async function stop(id: string) {
  const epoch = simulatorEpoch()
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
    if (epoch !== simulatorEpoch())
      return
    if (!response.ok)
      throw new Error(payload?.message || payload?.error || t('simulator-did-not-stop'))
    stoppedHere.add(id)
    forgetSimulator(appId, id)
    if (!unmounted && appId === props.appId)
      refresh(true)
  }
  catch (cause) {
    if (!unmounted && appId === props.appId && epoch === simulatorEpoch())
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
        :app-id="appId"
        :rows="rows"
        :is-loading="listing"
        :busy="pending !== '' || stoppingId !== ''"
        :stopping-id="stoppingId"
        @stop="stop"
        @reload="refresh()"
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
