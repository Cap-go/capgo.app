<script setup lang="ts">
import type { BuilderPlatform, BuilderSetupMethod, BuilderStepStatus } from '~/services/builderOnboardingChecklist'
import type { ChecklistTaskListMode } from '~/utils/onboardingSetupMode'
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { toast } from 'vue-sonner'
import { useSetupMethodPreference } from '~/composables/useSetupMethodPreference'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconAndroid from '~/icons/brands/android.svg?component'
import IconApple from '~/icons/brands/apple.svg?component'
import IconCheck from '~/icons/check.svg?component'
import IconChevronDown from '~/icons/chevron-down.svg?component'
import IconCircle from '~/icons/circle.svg?component'
import IconCopy from '~/icons/copy.svg?component'
import IconEyeOff from '~/icons/eye-off.svg?component'
import IconEye from '~/icons/eye.svg?component'
import IconFileText from '~/icons/file-text.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconMinus from '~/icons/minus.svg?component'
import IconSparkles from '~/icons/sparkles.svg?component'
import IconTerminal from '~/icons/terminal.svg?component'
import { isOpenOnboardingStepStatus } from '~/services/appOnboarding'
import { BUILDER_STEP_IDS, maskBuilderCommand, parseBuilderOnboarding, startedBuilderPlatforms } from '~/services/builderOnboardingChecklist'
import { resolveBuildOutcome } from '~/services/buildLiveStream'
import { useConsole } from '~/services/console'
import { resolveDualChecklistResume } from '~/utils/dualOnboardingChecklists'
import { initialChecklistOpen } from '~/utils/onboardingSetupMode'
import { skipOnboardingStep } from '~/utils/onboardingSkipStep'
import AppOnboardingBuilderAiSetup from './AppOnboardingBuilderAiSetup.vue'
import AppOnboardingSkipStep from './AppOnboardingSkipStep.vue'
import BuildLiveProgress from './BuildLiveProgress.vue'

const props = withDefaults(defineProps<{
  appId: string
  initialOnboarding?: unknown
  command: string
  commandError?: boolean
  commandCopied?: boolean
  aiCopied?: boolean
  hiding: boolean
  leaving: boolean
  active?: boolean
  hideFooter?: boolean
  initialPlatform?: BuilderPlatform | null
  completionAction?: string
  preserveSelection?: boolean
  /** hidden: one next step, no counts or list. open: list expanded (AI setup). */
  taskList?: ChecklistTaskListMode
}>(), { active: true, taskList: 'default' })

const emit = defineEmits<{
  copyCommand: []
  retryCommand: []
  methodSelected: [method: BuilderSetupMethod]
  copyAi: [placement: 'checklist']
  hide: []
  explore: []
  complete: []
  snapshot: [onboarding: unknown]
  platformChanged: [platform: BuilderPlatform]
}>()

const { t } = useI18n()
const capgo = useConsole()
const setupMethod = useSetupMethodPreference()
// The AI assistant is recommended unless the user last picked the manual way; a pick here wins.
const pickedMethod = ref<BuilderSetupMethod | null>(null)
const method = computed<BuilderSetupMethod>(() => pickedMethod.value ?? (setupMethod.manualFirst.value ? 'terminal' : 'ai'))
const showApiKey = ref(false)
// Once a platform has started, the setup folds away so the build progress stays above the fold.
const setupOpen = ref(false)
const panelId = useId()
const onboarding = ref(parseBuilderOnboarding(props.initialOnboarding))
const viewedPlatform = ref<BuilderPlatform | null>(props.initialPlatform ?? onboarding.value.selectedPlatform)
const selectedIds = ref<Partial<Record<BuilderPlatform, string | null>>>({})
const selectedId = computed({
  get: () => viewedPlatform.value ? selectedIds.value[viewedPlatform.value] ?? null : null,
  set: (id: string | null) => {
    if (viewedPlatform.value)
      selectedIds.value[viewedPlatform.value] = id
  },
})
const refreshError = ref(false)
let refreshTimer: ReturnType<typeof setInterval> | undefined
// Each read has its own slot. Abort also invalidates late results if the transport ignores cancellation.
function createPoll() {
  let current: AbortController | undefined
  let timeout: ReturnType<typeof setTimeout>

  function cancel() {
    clearTimeout(timeout)
    current?.abort()
    current = undefined
  }

  async function run(read: (signal: AbortSignal) => Promise<void>) {
    if (current)
      return
    const controller = new AbortController()
    current = controller
    timeout = setTimeout(cancel, 30_000)
    try {
      await read(controller.signal)
    }
    finally {
      if (current === controller) {
        clearTimeout(timeout)
        current = undefined
      }
    }
  }

  return { run, cancel }
}

const progressPoll = createPoll()
const buildPoll = createPoll()
function cancelPolls() {
  progressPoll.cancel()
  buildPoll.cancel()
}

watch([() => props.appId, () => props.active, viewedPlatform], cancelPolls, { flush: 'sync' })
let hasLoadedPlatform = false
let hasInteractedWithPlatform = false
const BUILD_STEP_ID = 'successful_cloud_build'
// Dev-only scripted build: `?buildDemo=success|store|failure[&platform=android]`.
const route = useRoute()
const buildDemo = import.meta.env.DEV && typeof route.query.buildDemo === 'string' ? route.query.buildDemo : undefined
// Builds followed live in the build step, per platform: running ones, or any requested since this page opened.
const sessionStartedAt = Date.now()
const liveBuildIds = ref<Partial<Record<BuilderPlatform, string>>>({})
// Retry hides a failed build so the step instructions come back until the next build.
const dismissedBuildIds = ref<string[]>([])

watch(() => props.initialOnboarding, (value) => {
  onboarding.value = parseBuilderOnboarding(value)
  viewedPlatform.value ??= onboarding.value.selectedPlatform
})

watch(() => props.appId, () => {
  onboarding.value = parseBuilderOnboarding(props.initialOnboarding)
  viewedPlatform.value = props.initialPlatform ?? onboarding.value.selectedPlatform
  selectedIds.value = {}
  hasLoadedPlatform = false
  hasInteractedWithPlatform = false
  liveBuildIds.value = {}
  dismissedBuildIds.value = []
  refreshError.value = false
})

const steps = computed(() => {
  const platform = viewedPlatform.value
  if (!platform)
    return []
  return BUILDER_STEP_IDS[platform].map((id, index) => ({
    id,
    index,
    status: onboarding.value.steps[platform][id] ?? 'pending',
    title: t(`builder-checklist-${platform}-${id}-title`),
    description: t(`builder-checklist-${platform}-${id}-description`),
  }))
})
const doneCount = computed(() => steps.value.filter(step => step.status === 'done' || step.status === 'skipped').length)
const currentStep = computed(() => steps.value.find(step => step.status !== 'done' && step.status !== 'skipped'))
const selectedStep = computed(() => steps.value.find(step => step.id === selectedId.value) ?? currentStep.value ?? steps.value.at(-1))
const canSkipSelected = computed(() => !!selectedStep.value && isOpenOnboardingStepStatus(selectedStep.value.status))
// Every step is shown by default on wide screens; new manual signups only see their next step.
const checklistOpen = ref(initialChecklistOpen(props.taskList, typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches))
const showTaskList = computed(() => props.taskList !== 'hidden')
const skipping = ref(false)
const completed = computed(() => steps.value.length > 0
  && steps.value.every(step => step.status === 'done' || step.status === 'skipped')
  && steps.value.at(-1)?.status === 'done')
const liveBuildId = computed(() => {
  const platform = viewedPlatform.value
  if (!platform || selectedStep.value?.id !== BUILD_STEP_ID)
    return null
  const id = buildDemo ? 'demo' : liveBuildIds.value[platform]
  return id && !dismissedBuildIds.value.includes(id) ? id : null
})
const startedPlatforms = computed(() => startedBuilderPlatforms(onboarding.value))
// Steps show up once the CLI or the assistant reports a platform; the dev build demo opens on one.
const showProgress = computed(() => !!viewedPlatform.value && (startedPlatforms.value.includes(viewedPlatform.value) || !!buildDemo))
const progressPlatforms = computed(() => buildDemo && viewedPlatform.value && !startedPlatforms.value.includes(viewedPlatform.value)
  ? [...startedPlatforms.value, viewedPlatform.value]
  : startedPlatforms.value)
const displayedCommand = computed(() => showApiKey.value ? props.command : maskBuilderCommand(props.command))
const cicdGuidePath = computed(() => {
  const query = new URLSearchParams({ product: 'builder', ...(viewedPlatform.value ? { platform: viewedPlatform.value } : {}) })
  return `/app/${encodeURIComponent(props.appId)}/ci-cd?${query}`
})
const guideHref = computed(() => {
  if (viewedPlatform.value === 'android' && selectedStep.value?.id === 'connect_google_play')
    return 'https://capgo.app/docs/cli/reference/build/'
  return viewedPlatform.value ? `https://capgo.app/docs/cli/cloud-build/${viewedPlatform.value}/` : ''
})

// Follow the platform the CLI or the assistant started, keeping the user's pick when both started.
watch([startedPlatforms, viewedPlatform], ([started, platform]) => {
  if (buildDemo || !started.length || (platform && started.includes(platform)))
    return
  const preferred = onboarding.value.selectedPlatform
  const next = preferred && started.includes(preferred) ? preferred : started[0]
  viewedPlatform.value = next
  emit('platformChanged', next)
}, { immediate: true })

watch(() => props.initialPlatform, (platform) => {
  if (platform)
    viewedPlatform.value = platform
})

watch([viewedPlatform, () => currentStep.value?.id], ([platform, id], [previousPlatform, previous]) => {
  if (selectedId.value === null || (platform === previousPlatform && selectedId.value === previous))
    selectedId.value = id ?? null
}, { immediate: true })

function applyRefreshedOnboarding(rawOnboarding: unknown) {
  onboarding.value = parseBuilderOnboarding(rawOnboarding)
  if (props.preserveSelection && !hasLoadedPlatform) {
    if (!hasInteractedWithPlatform)
      viewedPlatform.value = resolveDualChecklistResume(rawOnboarding, { platform: props.initialPlatform ?? undefined }).platform
    if (viewedPlatform.value)
      emit('platformChanged', viewedPlatform.value)
  }
  hasLoadedPlatform = true
  viewedPlatform.value ??= onboarding.value.selectedPlatform
  emit('snapshot', rawOnboarding)
}

function retryOnboarding() {
  progressPoll.cancel()
  void refreshOnboarding()
}

function refreshOnboarding() {
  if (!props.active)
    return
  return progressPoll.run(async (signal) => {
    try {
      const { data, error } = await capgo.from('apps').select('onboarding').eq('app_id', props.appId).abortSignal(signal).maybeSingle()
      if (signal.aborted)
        return
      refreshError.value = !!error
      if (!error && data)
        applyRefreshedOnboarding(data.onboarding)
    }
    catch (error) {
      if (signal.aborted)
        return
      console.error('Cannot refresh builder onboarding progress', error)
      refreshError.value = true
    }
  })
}

function refreshLatestBuild() {
  const platform = viewedPlatform.value
  if (!platform || buildDemo || !props.active)
    return
  return buildPoll.run(async (signal) => {
    const { data, error } = await capgo
      .from('build_requests')
      .select('id, status, created_at')
      .eq('app_id', props.appId)
      .eq('platform', platform)
      .order('created_at', { ascending: false })
      .abortSignal(signal)
      .limit(1)
    const latest = data?.[0]
    if (signal.aborted || error || !latest)
      return
    const running = !resolveBuildOutcome(null, latest.status)
    if (running || Date.parse(latest.created_at) >= sessionStartedAt)
      liveBuildIds.value = { ...liveBuildIds.value, [platform]: latest.id }
  })
}

onMounted(() => {
  if (buildDemo) {
    const demoPlatform = route.query.platform
    if (demoPlatform === 'ios' || demoPlatform === 'android') {
      hasInteractedWithPlatform = true
      viewedPlatform.value = demoPlatform
    }
  }
  void refreshOnboarding()
  void refreshLatestBuild()
  refreshTimer = setInterval(() => {
    if (document.visibilityState !== 'visible' || props.active === false)
      return
    // Keep reading progress after one platform completes so the other platform can still appear.
    void refreshOnboarding()
    if (!completed.value)
      void refreshLatestBuild()
  }, 5000)
})

// Let the app reset and automatic platform selection settle before starting new reads.
watch([viewedPlatform, () => props.appId, () => props.active], () => {
  if (!completed.value)
    void refreshLatestBuild()
}, { flush: 'post' })
watch([() => props.appId, () => props.active], () => void refreshOnboarding(), { flush: 'post' })

// The demo opens straight on the build step.
watch(viewedPlatform, (platform) => {
  if (buildDemo && platform)
    selectedIds.value[platform] = BUILD_STEP_ID
}, { immediate: true })

onUnmounted(() => {
  cancelPolls()
  if (refreshTimer)
    clearInterval(refreshTimer)
})

function selectPlatform(platform: BuilderPlatform) {
  hasInteractedWithPlatform = true
  viewedPlatform.value = platform
  if (!props.preserveSelection)
    selectedId.value = null
  emit('platformChanged', platform)
}

function selectMethod(next: BuilderSetupMethod) {
  const previous = method.value
  // Record every click so a preference loaded later cannot override it.
  pickedMethod.value = next
  if (previous === next)
    return
  emit('methodSelected', next)
  void setupMethod.rememberSetupMethod(next === 'terminal' ? 'manual' : 'ai')
}

function selectStep(id: string) {
  hasInteractedWithPlatform = true
  selectedId.value = id
  // AI setup keeps the list open so the agent's progress stays visible.
  if (props.taskList !== 'open')
    checklistOpen.value = false
}

async function skipSelectedStep(reason: string) {
  const platform = viewedPlatform.value
  const step = selectedStep.value
  if (!platform || !step)
    return
  const appId = props.appId
  skipping.value = true
  try {
    const value = await skipOnboardingStep(appId, `builder.${platform}.${step.id}`, reason)
    if (appId !== props.appId)
      return
    if (value !== undefined) {
      progressPoll.cancel()
      onboarding.value = parseBuilderOnboarding(value)
      emit('snapshot', value)
    }
    // Fall back to the next open task, unless the user picked another one meanwhile.
    if (selectedIds.value[platform] === step.id)
      selectedIds.value[platform] = null
  }
  catch (error) {
    console.error('Cannot skip builder onboarding step', error)
    toast.error(t('setup-checklist-skip-step-error'))
  }
  finally {
    skipping.value = false
  }
}

function statusLabel(status: BuilderStepStatus) {
  if (status === 'done')
    return t('app-onboarding-cli-step-done')
  if (status === 'skipped')
    return t('app-onboarding-cli-step-skipped')
  return t('app-onboarding-cli-step-pending')
}
</script>

<template>
  <div class="mx-auto max-w-[1080px] space-y-6" data-test="builder-checklist">
    <header>
      <p class="mb-4 flex items-center gap-3 text-sm text-slate-500 dark:text-slate-400">
        <span>{{ t('setup-checklist-app-created') }}</span>
        <IconArrowRight class="h-3.5 w-3.5" aria-hidden="true" />
        <span class="font-medium text-slate-800 dark:text-slate-200">{{ t('builder-checklist-breadcrumb') }}</span>
      </p>
      <h1 class="text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl dark:text-white">
        {{ t('builder-checklist-title') }}
      </h1>
      <p class="mt-3 max-w-3xl text-base leading-7 text-slate-600 dark:text-slate-300">
        {{ t('builder-checklist-subtitle') }}
      </p>
    </header>

    <template v-if="!completed">
      <div v-if="showProgress" class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-slate-200 bg-white px-5 py-3 shadow-sm dark:border-white/15 dark:bg-slate-900" data-test="builder-checklist-setup-summary">
        <!-- The card pick is not what started the setup (the CLI or another assistant may have), so no method is named. -->
        <IconCheck class="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <p class="min-w-0 flex-1 text-sm font-semibold text-slate-950 dark:text-white">
          {{ t('builder-checklist-setup-started') }}
        </p>
        <button type="button" class="d-btn d-btn-ghost min-h-11 px-2 text-sky-700 dark:text-azure-300" :aria-expanded="setupOpen" :aria-controls="setupOpen ? `${panelId}-setup` : undefined" data-test="builder-checklist-setup-toggle" @click="setupOpen = !setupOpen">
          {{ setupOpen ? t('builder-checklist-hide-setup') : t('builder-checklist-show-setup') }}
          <IconChevronDown class="h-4 w-4 shrink-0" :class="{ 'rotate-180': setupOpen }" aria-hidden="true" />
        </button>
      </div>

      <div v-if="!showProgress || setupOpen" :id="`${panelId}-setup`" class="space-y-6">
        <div class="grid gap-3 sm:grid-cols-2" role="group" :aria-label="t('builder-checklist-method-title')" data-test="builder-checklist-methods">
          <button
            v-for="option in (['ai', 'terminal'] as const)"
            :key="option"
            type="button"
            class="flex min-h-20 items-center gap-4 rounded-2xl border bg-white px-5 py-4 text-left shadow-sm transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure-500 dark:bg-slate-900"
            :class="method === option ? 'border-azure-500 ring-1 ring-azure-500/30 dark:border-azure-400' : 'border-slate-200 hover:border-slate-400 dark:border-white/15 dark:hover:border-white/35'"
            :aria-pressed="method === option"
            :data-test="`builder-method-${option}`"
            @click="selectMethod(option)"
          >
            <span class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-azure-500/10 text-sky-700 dark:text-azure-300" aria-hidden="true">
              <IconSparkles v-if="option === 'ai'" class="h-5 w-5" />
              <IconTerminal v-else class="h-5 w-5" />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-base font-semibold text-slate-950 dark:text-white">{{ t(`builder-checklist-method-${option}`) }}</span>
              <span class="mt-0.5 block text-sm text-slate-500 dark:text-slate-400">{{ t(`builder-checklist-method-${option}-description`) }}</span>
            </span>
            <span v-if="option === 'ai'" class="shrink-0 rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">{{ t('builder-checklist-method-recommended') }}</span>
          </button>
        </div>

        <AppOnboardingBuilderAiSetup v-if="method === 'ai'" :copied="aiCopied" @copy="emit('copyAi', 'checklist')" />

        <section v-else class="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/15 dark:bg-slate-900" :aria-labelledby="`${panelId}-terminal-title`" data-test="builder-checklist-terminal">
          <h2 :id="`${panelId}-terminal-title`" class="flex items-center gap-3 text-base font-semibold text-slate-950 dark:text-white">
            <span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-azure-500/30 text-sm text-sky-700 dark:text-azure-300" aria-hidden="true">1</span>
            {{ t('builder-checklist-terminal-title') }}
          </h2>
          <div v-if="command" class="mt-4 flex flex-wrap items-center gap-2 rounded-xl bg-slate-950 py-2 pl-4 pr-2">
            <code class="min-w-0 flex-1 whitespace-pre-wrap break-all py-2 text-sm leading-6 text-sky-200" data-test="builder-checklist-command">{{ displayedCommand }}</code>
            <button type="button" class="d-btn d-btn-ghost h-auto min-h-11 gap-2 px-3 py-2 text-xs text-slate-200 hover:bg-white/10" :aria-pressed="showApiKey" data-test="builder-checklist-command-reveal" @click="showApiKey = !showApiKey">
              <IconEyeOff v-if="showApiKey" class="h-4 w-4 shrink-0" aria-hidden="true" />
              <IconEye v-else class="h-4 w-4 shrink-0" aria-hidden="true" />
              {{ showApiKey ? t('builder-checklist-hide-key') : t('builder-checklist-show-key') }}
            </button>
            <button type="button" class="d-btn d-btn-ghost h-auto min-h-11 gap-2 px-3 py-2 text-xs text-slate-200 hover:bg-white/10" data-test="builder-checklist-command-copy" @click="emit('copyCommand')">
              <IconCheck v-if="commandCopied" class="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
              <IconCopy v-else class="h-4 w-4 shrink-0" aria-hidden="true" />
              {{ commandCopied ? t('setup-checklist-command-copied') : t('builder-checklist-copy-command') }}
            </button>
          </div>
          <div v-else-if="commandError" role="alert" class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-400/40 dark:bg-amber-500/10 dark:text-amber-200" data-test="builder-checklist-command-error">
            <span>{{ t('app-onboarding-command-apikey-error') }}</span>
            <button type="button" class="d-btn d-btn-sm min-h-9 border-amber-400 bg-white text-amber-900 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-slate-900 dark:text-amber-200" data-test="builder-checklist-command-retry" @click="emit('retryCommand')">
              {{ t('retry') }}
            </button>
          </div>
          <output v-else class="mt-4 block rounded-xl bg-slate-950 p-4 text-sm text-slate-300">{{ t('app-onboarding-command-apikey-loading') }}</output>
          <p class="mt-3 text-sm leading-6 text-slate-500 dark:text-slate-400">
            {{ t('builder-checklist-command-location') }}
          </p>
        </section>
      </div>
    </template>

    <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900" :aria-labelledby="`${panelId}-build-title`" data-test="builder-checklist-build">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 :id="`${panelId}-build-title`" class="text-lg font-semibold text-slate-950 dark:text-white">
          {{ t('builder-checklist-build-title') }}
        </h2>
        <div v-if="showProgress" class="flex flex-wrap gap-2" data-test="builder-checklist-platforms">
          <button
            v-for="platform in progressPlatforms"
            :key="platform"
            type="button"
            class="d-btn h-auto min-h-11 gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold shadow-none focus-visible:ring-2 focus-visible:ring-azure-500"
            :class="viewedPlatform === platform ? 'border-azure-500 bg-azure-500/10 text-sky-800 dark:text-azure-200' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400 dark:border-white/15 dark:bg-slate-900 dark:text-slate-300'"
            :aria-pressed="viewedPlatform === platform"
            :data-test="`builder-platform-${platform}`"
            @click="selectPlatform(platform)"
          >
            <IconApple v-if="platform === 'ios'" class="h-4 w-4 shrink-0" aria-hidden="true" />
            <IconAndroid v-else class="h-4 w-4 shrink-0" aria-hidden="true" />
            {{ t('builder-checklist-platform-detected', { platform: t(`builder-checklist-platform-${platform}`) }) }}
          </button>
        </div>
      </div>

      <template v-if="showProgress && viewedPlatform && selectedStep">
        <div v-if="showTaskList" class="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6" data-test="builder-checklist-progress">
          <p class="shrink-0 text-sm font-medium text-slate-800 dark:text-slate-200" aria-live="polite" aria-atomic="true">
            {{ t('setup-checklist-progress', { done: doneCount, total: steps.length }) }}
          </p>
          <progress class="d-progress h-2.5 w-full text-primary-500" :value="doneCount" :max="steps.length" :aria-label="t('setup-checklist-progress', { done: doneCount, total: steps.length })" />
        </div>

        <div class="grid overflow-hidden rounded-xl border border-slate-200 dark:border-white/15" :class="{ 'lg:grid-cols-[minmax(0,0.38fr)_minmax(0,0.62fr)]': checklistOpen && showTaskList }">
          <nav v-if="showTaskList" class="border-b border-slate-200 px-4 py-3 sm:px-6 dark:border-white/15" :class="{ 'sm:py-6 lg:border-b-0 lg:border-r': checklistOpen }" :aria-label="t('builder-checklist-tasks-title')">
            <!-- Show every step by default; users can hide the list. -->
            <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <h2 class="text-lg font-semibold text-slate-950 dark:text-white">
                {{ t('builder-checklist-tasks-title') }}
              </h2>
              <button
                type="button"
                class="d-btn d-btn-ghost min-h-11 px-2 text-sky-700 dark:text-azure-300"
                :aria-expanded="checklistOpen"
                :aria-controls="`${panelId}-list`"
                data-test="builder-checklist-toggle"
                @click="checklistOpen = !checklistOpen"
              >
                {{ checklistOpen ? t('setup-checklist-hide-steps') : t('setup-checklist-show-steps', { total: steps.length }) }}
                <IconChevronDown class="h-4 w-4 shrink-0" :class="{ 'rotate-180': checklistOpen }" aria-hidden="true" />
              </button>
            </div>
            <p v-if="checklistOpen" class="mt-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
              {{ t('builder-checklist-tasks-subtitle') }}
            </p>
            <ol :id="`${panelId}-list`" class="mt-4" :class="checklistOpen ? 'block' : 'hidden'">
              <li v-for="step in steps" :key="step.id" class="border-b border-slate-100 last:border-b-0 dark:border-white/10" :data-test="`builder-step-${step.id}`" :data-status="step.status">
                <button
                  type="button"
                  class="flex min-h-14 w-full items-start gap-3 rounded-xl px-3 py-4 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 focus-visible:ring-inset"
                  :class="selectedStep.id === step.id ? 'bg-azure-500/5 text-primary-500 dark:bg-azure-500/10 dark:text-azure-300' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-white/5'"
                  :aria-current="currentStep?.id === step.id ? 'step' : undefined"
                  :aria-label="t('setup-checklist-view-task', { task: step.title, status: statusLabel(step.status) })"
                  @click="selectStep(step.id)"
                >
                  <IconCheck v-if="step.status === 'done'" class="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" :aria-label="statusLabel(step.status)" />
                  <IconMinus v-else-if="step.status === 'skipped'" class="mt-0.5 h-5 w-5 shrink-0 text-slate-400 dark:text-slate-500" :aria-label="statusLabel(step.status)" />
                  <IconCircle v-else class="mt-0.5 h-5 w-5 shrink-0" :class="currentStep?.id === step.id ? 'text-azure-500' : 'text-slate-400'" :aria-label="statusLabel(step.status)" />
                  <span class="mt-0.5 shrink-0 text-xs text-slate-400" aria-hidden="true">{{ step.index + 1 }}.</span>
                  <span class="min-w-0 flex-1 text-base leading-6" :class="{ 'font-medium': selectedStep.id === step.id }">
                    {{ step.title }}
                    <span v-if="currentStep?.id === step.id" class="mt-2 block w-fit rounded-md bg-azure-500/10 px-2 py-0.5 text-xs font-medium text-sky-700 dark:text-azure-300">{{ t('setup-checklist-current-task') }}</span>
                  </span>
                </button>
              </li>
            </ol>
            <div v-if="checklistOpen && hideFooter" class="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-slate-100 px-3 pt-3 dark:border-white/10" data-test="builder-checklist-cicd-step">
              <p class="min-w-0 text-sm leading-5 text-slate-600 dark:text-slate-300">
                <span class="font-medium text-slate-500 dark:text-slate-400">{{ t('setup-checklist-optional-next-step') }}</span>
                <span class="mx-1 text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
                <span class="font-medium text-slate-800 dark:text-slate-200">{{ t('builder-checklist-cicd-title') }}</span>
              </p>
              <RouterLink :to="cicdGuidePath" class="inline-flex min-h-11 shrink-0 items-center gap-1.5 text-sm font-medium text-sky-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure-500 dark:text-azure-300" data-test="builder-checklist-cicd-link">
                <span>{{ t('setup-checklist-cicd-start') }}</span>
                <IconArrowRight class="h-4 w-4 shrink-0" aria-hidden="true" />
              </RouterLink>
            </div>
          </nav>

          <div class="flex min-w-0 flex-col px-5 py-6 sm:p-8" data-test="builder-checklist-instructions">
            <template v-if="completed">
              <BuildLiveProgress
                v-if="liveBuildId && viewedPlatform"
                :key="liveBuildId"
                class="mb-8"
                embedded
                :app-id="appId"
                :build-id="liveBuildId"
                :platform="viewedPlatform"
                :demo="buildDemo"
                @retry="dismissedBuildIds.push(liveBuildId)"
              />
              <IconCheck class="mb-4 h-8 w-8 text-emerald-600" aria-hidden="true" />
              <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
                {{ t('builder-checklist-complete-title') }}
              </h2>
              <p class="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
                {{ t('builder-checklist-complete-description') }}
              </p>
              <div class="mt-6 flex flex-wrap items-center gap-2">
                <button type="button" class="d-btn min-h-12 d-btn-primary" :disabled="hiding || leaving" @click="emit('complete')">
                  {{ completionAction || t('setup-checklist-open-app') }}
                  <IconArrowRight class="h-4 w-4" aria-hidden="true" />
                </button>
                <RouterLink :to="cicdGuidePath" class="d-btn min-h-12 border-slate-300 bg-white px-4 text-slate-700 hover:border-slate-400 hover:bg-slate-50 dark:border-white/20 dark:bg-slate-900 dark:text-slate-200" data-test="builder-checklist-complete-cicd">
                  {{ t('setup-checklist-cicd-complete-action') }}
                </RouterLink>
              </div>
            </template>
            <template v-else>
              <p class="text-sm font-medium text-sky-700 dark:text-azure-400">
                {{ showTaskList ? t(selectedStep.id === currentStep?.id ? 'setup-checklist-current-task-number' : 'setup-checklist-task-number', { number: selectedStep.index + 1, total: steps.length }) : t('setup-checklist-next-step') }}
              </p>
              <h2 class="mt-2 text-2xl font-semibold leading-tight text-slate-950 dark:text-white">
                {{ selectedStep.title }}
              </h2>
              <p class="mt-4 max-w-prose text-base leading-7 text-slate-600 dark:text-slate-300">
                {{ selectedStep.description }}
              </p>

              <p class="mt-5 flex items-start gap-3 rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-600 dark:bg-slate-950/60 dark:text-slate-300">
                <IconInfo class="mt-0.5 h-4 w-4 shrink-0 text-azure-500" aria-hidden="true" />
                {{ t(method === 'ai' ? 'builder-checklist-follow-assistant' : 'builder-checklist-follow-terminal') }}
              </p>

              <BuildLiveProgress
                v-if="liveBuildId"
                :key="liveBuildId"
                class="mt-7"
                embedded
                :app-id="appId"
                :build-id="liveBuildId"
                :platform="viewedPlatform"
                :demo="buildDemo"
                @retry="dismissedBuildIds.push(liveBuildId)"
              />
              <output v-else class="mt-7 block border-t border-slate-200 py-5 text-sm dark:border-white/15" aria-live="polite" aria-atomic="true">
                <span class="flex items-center gap-3 font-medium text-slate-800 dark:text-slate-200">
                  <IconInfo v-if="refreshError" class="h-5 w-5 text-amber-600" aria-hidden="true" />
                  <IconCheck v-else-if="selectedStep.status === 'done'" class="h-5 w-5 text-emerald-600" aria-hidden="true" />
                  <IconMinus v-else-if="selectedStep.status === 'skipped'" class="h-5 w-5 text-slate-400" aria-hidden="true" />
                  <Spinner v-else-if="selectedStep.id === currentStep?.id" inline class="h-5 w-5 text-slate-400" aria-hidden="true" />
                  <IconCircle v-else class="h-5 w-5 text-slate-300 dark:text-slate-600" aria-hidden="true" />
                  {{ refreshError ? t('setup-checklist-refresh-error') : statusLabel(selectedStep.status) }}
                </span>
                <span class="mt-2 block pl-8 leading-6 text-slate-500 dark:text-slate-400">{{ t('builder-checklist-auto-progress') }}</span>
                <button v-if="refreshError" type="button" class="d-btn d-btn-ghost mt-2 min-h-11 text-sky-700 dark:text-azure-300" @click="retryOnboarding">{{ t('setup-checklist-retry') }}</button>
              </output>

              <AppOnboardingSkipStep v-if="canSkipSelected && !liveBuildId" :key="`${viewedPlatform}-${selectedStep.id}`" test-id="builder-checklist" :skipping="skipping" @skip="skipSelectedStep" />

              <div class="mt-auto flex flex-wrap items-stretch gap-2 pt-4" data-test="builder-checklist-task-actions">
                <button v-if="currentStep && currentStep.id !== selectedStep.id" type="button" class="d-btn d-btn-ghost h-auto min-h-11 gap-2 rounded-lg border-slate-200 bg-transparent px-3 py-2 text-sm font-medium text-slate-600 shadow-none hover:border-slate-300 hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-azure-500 focus-visible:ring-offset-2 dark:border-white/15 dark:text-slate-300 dark:hover:border-white/25 dark:hover:bg-white/5 dark:hover:text-white dark:focus-visible:ring-offset-slate-900 min-w-0 max-w-full shrink whitespace-normal" @click="selectStep(currentStep.id)">
                  {{ t('setup-checklist-return-current') }}
                </button>
                <a :href="guideHref" target="_blank" rel="noopener noreferrer" class="d-btn d-btn-ghost h-auto min-h-11 gap-2 rounded-lg border-slate-200 bg-transparent px-3 py-2 text-sm font-medium text-slate-600 shadow-none hover:border-slate-300 hover:bg-slate-100 hover:text-slate-950 focus-visible:ring-2 focus-visible:ring-azure-500 focus-visible:ring-offset-2 dark:border-white/15 dark:text-slate-300 dark:hover:border-white/25 dark:hover:bg-white/5 dark:hover:text-white dark:focus-visible:ring-offset-slate-900 min-w-0 max-w-full text-left whitespace-normal" data-test="builder-checklist-guide">
                  <IconFileText class="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{{ t('builder-checklist-guide', { platform: t(`builder-checklist-platform-${viewedPlatform}`) }) }}</span>
                </a>
              </div>
            </template>
          </div>
        </div>
      </template>

      <output v-else class="flex items-start gap-3 rounded-xl border border-dashed border-slate-300 px-5 py-4 dark:border-white/15" aria-live="polite" data-test="builder-checklist-waiting">
        <IconInfo v-if="refreshError" class="mt-0.5 h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
        <span v-else class="mt-2 h-2 w-2 shrink-0 rounded-full bg-azure-500 motion-safe:animate-pulse" aria-hidden="true" />
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-semibold text-slate-800 dark:text-slate-200">{{ refreshError ? t('setup-checklist-refresh-error') : t(method === 'ai' ? 'builder-checklist-waiting-ai' : 'builder-checklist-waiting-terminal') }}</span>
          <span v-if="!refreshError" class="mt-0.5 block text-sm leading-6 text-slate-500 dark:text-slate-400">{{ t('builder-checklist-waiting-description') }}</span>
          <button v-if="refreshError" type="button" class="d-btn d-btn-ghost mt-2 min-h-11 px-2 text-sky-700 dark:text-azure-300" data-test="builder-checklist-waiting-retry" @click="retryOnboarding">{{ t('setup-checklist-retry') }}</button>
        </span>
      </output>
    </section>

    <footer v-if="!hideFooter" class="flex flex-wrap items-center gap-x-5 gap-y-1" data-test="builder-checklist-footer">
      <p v-if="!completed" class="text-sm text-slate-500 dark:text-slate-400">
        {{ t('builder-checklist-cicd-prompt') }}
        <RouterLink :to="cicdGuidePath" class="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-sky-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-azure-500 dark:text-azure-300" data-test="builder-checklist-cicd-link">
          {{ t('setup-checklist-cicd-start') }}
        </RouterLink>
      </p>
      <button type="button" class="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-sky-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-azure-500 dark:text-azure-300" :disabled="hiding || leaving" data-test="builder-checklist-hide" @click="emit('hide')">
        <Spinner v-if="hiding" inline class="h-4 w-4" aria-hidden="true" />
        {{ t('app-onboarding-dont-show-again') }}
      </button>
      <button v-if="!completed" type="button" class="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-sky-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-azure-500 dark:text-azure-300 sm:ml-auto" :disabled="hiding || leaving" @click="emit('explore')">
        {{ t('setup-checklist-explore-dashboard') }}
        <IconArrowRight class="h-4 w-4" aria-hidden="true" />
      </button>
    </footer>
  </div>
</template>
