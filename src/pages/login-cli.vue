<script setup lang="ts">
import type { CliAiPromptOrganization } from '~/services/cliAiPrompt'
import type { RealtimeChannel } from '~/services/consoleClient'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import CliLoginSkippedOrganizations from '~/components/CliLoginSkippedOrganizations.vue'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import IconClipboard from '~/icons/clipboard.svg?component'
import IconEyeSlash from '~/icons/eye-off.svg?component'
import IconEye from '~/icons/eye.svg?component'
import IconInformationCircle from '~/icons/info.svg?component'
import IconKey from '~/icons/key.svg?component'
import IconSparkles from '~/icons/sparkles.svg?component'
import { parseAppOnboarding } from '~/services/appOnboarding'
import { buildCliAiSetupPrompt } from '~/services/cliAiPrompt'
import {
  createCliLoginKeyDependencies,
  getCliLoginDestination,
  isCliAiQuery,
  isMatchingCliLoginEvent,
  isValidCliLoginSession,
  prepareCliLoginKey,
} from '~/services/cliLogin'
import { useConsole } from '~/services/console'
import { formatLocalDate } from '~/services/date'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

type PageState = 'direct' | 'preparing' | 'empty' | 'ready' | 'success' | 'error'

const hiddenKey = 'capgo_xxxxxxxxxxxxxxxxxxxx'
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const capgo = useConsole()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const state = ref<PageState>('preparing')
const secret = ref<string | null>(null)
const revealed = ref(false)
const revealDialogOpen = ref(false)
const reused = ref(false)
const hashed = ref(false)
const expiresAt = ref<string | null>(null)
const skippedOrganizations = ref<Array<{ id: string, name: string }>>([])
const realtimeUnavailable = ref(false)
const destination = ref('/dashboard')
const channels: RealtimeChannel[] = []
const subscribeTimers = new Set<ReturnType<typeof setTimeout>>()
let prepareGeneration = 0
let isUnmounted = false
let isCompleting = false
const aiPromptOrganizations = ref<CliAiPromptOrganization[]>([])
const aiPromptSkippedOrganizations = ref<Array<{ id: string, name: string }>>([])
const aiMode = computed(() => isCliAiQuery(route.query.ai))
const displayedKey = computed(() => revealed.value && secret.value ? secret.value : hiddenKey)
const aiPrompt = computed(() => {
  if (!secret.value || aiPromptOrganizations.value.length === 0)
    return ''
  return buildCliAiSetupPrompt({
    apiKey: secret.value,
    organizations: aiPromptOrganizations.value,
    skippedOrganizations: aiPromptSkippedOrganizations.value,
  }, route.query.intent)
})
const revealButtonRef = useTemplateRef<HTMLButtonElement>('revealButtonRef')
const revealDialogRef = useTemplateRef<HTMLElement>('revealDialogRef')

function clearSecret(): void {
  revealDialogOpen.value = false
  revealed.value = false
  secret.value = null
  aiPromptOrganizations.value = []
  aiPromptSkippedOrganizations.value = []
}

function clearChannels(): void {
  for (const timer of subscribeTimers)
    clearTimeout(timer)
  subscribeTimers.clear()
  for (const channel of channels.splice(0))
    void capgo.removeChannel(channel)
}

async function resolveDestination(): Promise<string> {
  const accepted = organizationStore.organizations.filter(org => !isPendingOrganizationInvite(org))
  if (accepted.length !== 1 || accepted[0].app_count !== 1)
    return '/dashboard'
  const { data, error } = await capgo
    .from('apps')
    .select('app_id, need_onboarding')
    .eq('owner_org', accepted[0].gid)
    .limit(2)
  return error ? '/dashboard' : getCliLoginDestination(accepted.length, data ?? [])
}

async function complete(gen = prepareGeneration): Promise<void> {
  if (isUnmounted || isCompleting || state.value === 'success' || gen !== prepareGeneration)
    return
  isCompleting = true
  try {
    const nextDestination = await resolveDestination()
    if (isUnmounted || gen !== prepareGeneration)
      return
    destination.value = nextDestination
    state.value = 'success'
    clearSecret()
    clearChannels()
  }
  finally {
    isCompleting = false
  }
}

function subscribe(orgIds: string[], session: string, gen: number): Promise<boolean[]> {
  return Promise.all(orgIds.map(orgId => new Promise<boolean>((resolve) => {
    if (isUnmounted || gen !== prepareGeneration) {
      resolve(false)
      return
    }
    let settled = false
    // The event stream may hang before reporting a status; never leave the page preparing forever.
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (connected: boolean) => {
      if (settled)
        return
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
        subscribeTimers.delete(timer)
      }
      resolve(connected)
    }
    timer = setTimeout(() => finish(false), 15_000)
    subscribeTimers.add(timer)
    const channel = capgo.channel(`cli-events:org:${orgId}`)
      .on('broadcast', { event: 'cli-activity' }, (message) => {
        if (isUnmounted || gen !== prepareGeneration)
          return
        if (isMatchingCliLoginEvent(message.payload, session))
          void complete(gen)
      })
      .subscribe((status) => {
        if (isUnmounted || gen !== prepareGeneration) {
          finish(false)
          return
        }
        if (status === 'SUBSCRIBED') {
          // A late subscribe after the fallback timeout must clear the banner.
          realtimeUnavailable.value = false
          finish(true)
        }
        else {
          finish(false)
        }
      })
    if (isUnmounted || gen !== prepareGeneration) {
      void capgo.removeChannel(channel)
      finish(false)
      return
    }
    channels.push(channel)
  })))
}

async function prepare(): Promise<void> {
  const gen = ++prepareGeneration
  const isCurrent = () => !isUnmounted && gen === prepareGeneration
  if (!isCurrent())
    return
  isCompleting = false
  clearChannels()
  clearSecret()
  state.value = 'preparing'
  realtimeUnavailable.value = false
  const session = route.query.session
  if (!aiMode.value && !isValidCliLoginSession(session)) {
    state.value = 'direct'
    return
  }

  try {
    await organizationStore.awaitInitialLoad()
    if (!isCurrent())
      return
    const userId = main.user?.id ?? main.auth?.id
    if (!userId)
      throw new Error('Missing authenticated user')
    const result = await prepareCliLoginKey(
      organizationStore.organizations,
      createCliLoginKeyDependencies(capgo, userId),
    )
    if (!isCurrent())
      return
    skippedOrganizations.value = result.skippedOrganizations
    if (result.status === 'empty') {
      state.value = 'empty'
      return
    }
    const eligibleIds = new Set(result.eligibleOrgIds)
    aiPromptOrganizations.value = organizationStore.organizations
      .filter(organization => eligibleIds.has(organization.gid))
      .map(organization => ({
        id: organization.gid,
        name: organization.name,
        apps: organizationStore.getAppsByOrgId(organization.gid).map((app) => {
          const onboarding = parseAppOnboarding(app.onboarding)
          return {
            appId: app.app_id,
            name: app.name,
            todoListVersion: onboarding.todo_list_version,
            otaTodoListVersion: onboarding.ota_todo_list_version,
          }
        }),
      }))
    aiPromptSkippedOrganizations.value = organizationStore.organizations
      .filter(organization => !eligibleIds.has(organization.gid))
      .map(organization => ({ id: organization.gid, name: organization.name }))
    secret.value = result.secret
    reused.value = result.reused
    hashed.value = result.policy.hashed
    expiresAt.value = result.policy.expiresAt
    if (aiMode.value) {
      showReadyUnlessCompleted()
      return
    }
    if (!isValidCliLoginSession(session))
      throw new Error('Missing CLI login session')
    const connections = await subscribe(result.eligibleOrgIds, session, gen)
    if (!isCurrent()) {
      clearSecret()
      clearChannels()
      return
    }
    realtimeUnavailable.value = !connections.some(Boolean)
    showReadyUnlessCompleted()
  }
  catch (error) {
    if (!isCurrent())
      return
    console.error('Cannot prepare CLI login key', error)
    state.value = 'error'
  }
}

async function copyKey(): Promise<void> {
  if (!secret.value)
    return
  try {
    await navigator.clipboard.writeText(secret.value)
    toast.success(t('cli-login-copied'))
  }
  catch {
    toast.error(t('copy-fail'))
  }
}

async function copyAiPrompt(): Promise<void> {
  if (!aiPrompt.value)
    return
  try {
    await navigator.clipboard.writeText(aiPrompt.value)
    toast.success(t('cli-login-ai-copied'))
  }
  catch {
    toast.error(t('copy-fail'))
  }
}

function toggleReveal(): void {
  if (revealed.value) {
    revealed.value = false
    return
  }
  revealDialogOpen.value = true
}

function closeRevealDialog(): void {
  revealDialogOpen.value = false
}

function getRevealDialogFocusable(): HTMLElement[] {
  if (!revealDialogRef.value)
    return []
  return Array.from(revealDialogRef.value.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  )).filter(element => element.offsetParent !== null)
}

function onRevealDialogKeydown(event: KeyboardEvent): void {
  if (!revealDialogOpen.value)
    return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeRevealDialog()
    return
  }
  if (event.key !== 'Tab')
    return

  const focusable = getRevealDialogFocusable()
  if (focusable.length === 0)
    return
  const first = focusable[0]!
  const last = focusable[focusable.length - 1]!
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  }
  else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function confirmReveal(): void {
  revealed.value = true
  closeRevealDialog()
}

async function copyFromRevealDialog(): Promise<void> {
  await copyKey()
  closeRevealDialog()
}

function goToDestination(): void {
  void router.push(destination.value)
}

function showReadyUnlessCompleted(): void {
  if (state.value !== 'success')
    state.value = 'ready'
}

watch(revealDialogOpen, async (open) => {
  if (open) {
    window.addEventListener('keydown', onRevealDialogKeydown)
    await nextTick()
    getRevealDialogFocusable()[0]?.focus()
  }
  else {
    window.removeEventListener('keydown', onRevealDialogKeydown)
    await nextTick()
    revealButtonRef.value?.focus()
  }
})

onMounted(prepare)
onBeforeUnmount(() => {
  isUnmounted = true
  prepareGeneration += 1
  window.removeEventListener('keydown', onRevealDialogKeydown)
  clearSecret()
  clearChannels()
})
</script>

<template>
  <main class="flex min-h-full items-center justify-center bg-slate-100 px-4 py-10 dark:bg-slate-900">
    <section class="w-full max-w-xl rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-8">
      <header class="mb-6 flex items-center gap-3">
        <span class="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-100 text-primary dark:bg-orange-950/40">
          <IconSparkles v-if="aiMode" class="h-5 w-5" />
          <IconKey v-else class="h-5 w-5" />
        </span>
        <h1 class="text-2xl font-semibold text-slate-950 dark:text-white">
          {{ t(aiMode ? 'cli-login-ai-title' : 'cli-login-title') }}
        </h1>
      </header>

      <div v-if="state === 'preparing'" role="status" class="flex items-center gap-3 text-slate-600 dark:text-slate-300">
        <Spinner inline class="size-6 text-primary" aria-hidden="true" />
        <span>{{ t('cli-login-preparing') }}</span>
      </div>

      <div v-else-if="state === 'direct'" class="space-y-4">
        <h2 class="text-lg font-semibold">
          {{ t('cli-login-direct-title') }}
        </h2>
        <p>{{ t('cli-login-direct-description') }}</p>
        <a
          :href="resolveRouterHref(router, '/dashboard')"
          class="d-btn"
          @click="handleNavigationClick($event, () => router.push('/dashboard'))"
        >
          {{ t('dashboard') }}
        </a>
      </div>

      <div v-else-if="state === 'empty'" class="space-y-4">
        <p class="d-alert d-alert-warning">
          {{ t('cli-login-no-eligible') }}
        </p>
        <CliLoginSkippedOrganizations v-if="skippedOrganizations.length" :organizations="skippedOrganizations" />
        <a
          :href="resolveRouterHref(router, '/dashboard')"
          class="d-btn"
          @click="handleNavigationClick($event, () => router.push('/dashboard'))"
        >
          {{ t('dashboard') }}
        </a>
      </div>

      <div v-else-if="state === 'ready'" class="space-y-5">
        <template v-if="aiMode">
          <p class="text-slate-600 dark:text-slate-300">
            {{ t('cli-login-ai-description') }}
          </p>
          <div class="rounded-2xl border border-slate-200 bg-slate-50 p-5 dark:border-slate-700 dark:bg-slate-900/60">
            <div class="flex items-start gap-3">
              <IconSparkles class="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <p class="text-sm leading-6 text-slate-600 dark:text-slate-300">
                {{ t('cli-login-ai-caption') }}
              </p>
            </div>
            <button class="d-btn d-btn-primary mt-5 w-full" type="button" @click="copyAiPrompt">
              <IconClipboard class="h-4 w-4" /> {{ t('cli-login-ai-copy') }}
            </button>
          </div>
          <div class="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
            <IconInformationCircle class="mt-0.5 h-5 w-5 shrink-0 text-azure-500" aria-hidden="true" />
            <p class="text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('cli-login-ai-security-warning') }}
            </p>
          </div>
        </template>
        <template v-else>
          <p class="text-slate-600 dark:text-slate-300">
            {{ t('cli-login-paste-instruction') }}
          </p>
          <div class="flex flex-col gap-3 rounded-2xl border border-slate-200 p-3 sm:flex-row sm:items-center dark:border-slate-700">
            <code :class="revealed ? '' : 'select-none blur-[5px]'" class="min-w-0 flex-1 whitespace-normal break-all">{{ displayedKey }}</code>
            <div class="flex shrink-0 items-center gap-2 self-end sm:self-center">
              <button
                ref="revealButtonRef"
                class="d-btn d-btn-ghost d-btn-square d-btn-sm"
                type="button"
                :aria-label="t(revealed ? 'cli-login-hide-key' : 'cli-login-reveal-key')"
                :title="t(revealed ? 'cli-login-hide-key' : 'cli-login-reveal-key')"
                :aria-pressed="revealed"
                @click="toggleReveal"
              >
                <IconEyeSlash v-if="revealed" class="h-4 w-4" />
                <IconEye v-else class="h-4 w-4" />
              </button>
              <button class="d-btn d-btn-primary d-btn-sm" type="button" @click="copyKey">
                <IconClipboard class="h-4 w-4" /> {{ t('copy') }}
              </button>
            </div>
          </div>
          <p class="text-xs text-slate-500">
            {{ t('cli-login-copy-note') }}
          </p>
          <div class="flex items-start gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900/60">
            <IconInformationCircle class="mt-0.5 h-5 w-5 shrink-0 text-azure-500" aria-hidden="true" />
            <p class="text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('cli-login-security-warning') }}
            </p>
          </div>
        </template>
        <p v-if="hashed" class="text-sm text-amber-700 dark:text-amber-300">
          {{ t('cli-login-hashed-warning') }}
        </p>
        <p v-if="expiresAt" class="text-sm text-amber-700 dark:text-amber-300">
          {{ t('cli-login-expiration-warning', { date: formatLocalDate(expiresAt) }) }}
        </p>
        <CliLoginSkippedOrganizations v-if="skippedOrganizations.length" :organizations="skippedOrganizations" has-key />
        <output v-if="!aiMode" class="flex items-center text-sm" :class="realtimeUnavailable ? 'text-amber-700' : 'text-slate-500'">
          <template v-if="realtimeUnavailable">
            {{ t('cli-login-realtime-unavailable') }}
          </template>
          <template v-else>
            <span>{{ t('cli-login-waiting') }}</span>
            <Spinner inline class="size-4 ml-1" aria-hidden="true" />
          </template>
        </output>
        <p v-if="reused" class="flex items-start gap-1.5 pt-1 text-xs text-slate-400 dark:text-slate-500">
          <span aria-hidden="true">*</span>
          <span>{{ t('cli-login-reused') }}</span>
        </p>
      </div>

      <div v-else-if="state === 'success'" class="space-y-5 text-center">
        <IconCheckCircle class="mx-auto h-12 w-12 text-emerald-500" />
        <h2 class="text-xl font-semibold">
          {{ t('cli-login-success-title') }}
        </h2>
        <a
          :href="resolveRouterHref(router, destination)"
          class="d-btn d-btn-primary"
          @click="handleNavigationClick($event, goToDestination)"
        >
          {{ t(destination.endsWith('/getting-started') ? 'cli-login-continue-setup' : 'dashboard') }}
        </a>
      </div>

      <div v-else class="space-y-4">
        <p class="d-alert d-alert-error">
          {{ t('cli-login-error') }}
        </p>
        <div class="flex gap-2">
          <button class="d-btn d-btn-primary" type="button" @click="prepare">
            {{ t('retry') }}
          </button>
          <a
            :href="resolveRouterHref(router, '/dashboard')"
            class="d-btn"
            @click="handleNavigationClick($event, () => router.push('/dashboard'))"
          >
            {{ t('dashboard') }}
          </a>
        </div>
      </div>
    </section>

    <Teleport to="body">
      <div
        v-if="revealDialogOpen"
        class="d-modal d-modal-open z-50"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cli-login-reveal-dialog-title"
        aria-describedby="cli-login-reveal-dialog-description"
      >
        <div ref="revealDialogRef" class="d-modal-box w-[calc(100vw-2rem)] max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-800">
          <h2 id="cli-login-reveal-dialog-title" class="text-xl font-semibold text-slate-950 dark:text-white">
            {{ t('cli-login-reveal-dialog-title') }}
          </h2>
          <p id="cli-login-reveal-dialog-description" class="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
            {{ t('cli-login-reveal-dialog-description') }}
          </p>
          <div class="d-modal-action flex-wrap">
            <button class="d-btn d-btn-ghost" type="button" @click="closeRevealDialog">
              {{ t('cancel') }}
            </button>
            <button class="d-btn" type="button" @click="copyFromRevealDialog">
              <IconClipboard class="h-4 w-4" /> {{ t('copy') }}
            </button>
            <button class="d-btn d-btn-primary" type="button" @click="confirmReveal">
              <IconEye class="h-4 w-4" /> {{ t('cli-login-reveal-key') }}
            </button>
          </div>
        </div>
        <button
          type="button"
          class="d-modal-backdrop bg-black/50"
          :aria-label="t('cancel')"
          @click="closeRevealDialog"
        />
      </div>
    </Teleport>
  </main>
</template>

<route lang="yaml">
meta:
  layout: naked
</route>
