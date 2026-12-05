<script setup lang="ts">
import type { Component } from 'vue'
import { computed, onMounted, onUnmounted, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { toast } from 'vue-sonner'
import IconArrowLeft from '~icons/lucide/arrow-left'
import IconCheck from '~icons/lucide/check'
import IconCheckCircle from '~icons/lucide/check-circle-2'
import IconClipboard from '~icons/lucide/clipboard'
import IconExternalLink from '~icons/lucide/external-link'
import IconLoader from '~icons/lucide/loader-2'
import IconPlay from '~icons/lucide/play'
import IconSettings from '~icons/lucide/settings-2'
import IconTerminal from '~icons/lucide/terminal-square'
import IconAndroid from '~icons/mdi/android'
import IconApple from '~icons/mdi/apple'
import AiAgentTaskCard from '~/components/dashboard/AiAgentTaskCard.vue'
import BuildLiveProgress from '~/components/dashboard/BuildLiveProgress.vue'
import TechnicalTeammateInviteCard from '~/components/dashboard/TechnicalTeammateInviteCard.vue'
import { useSetupMethodPreference } from '~/composables/useSetupMethodPreference'
import { createDefaultApiKey, findUsablePlainApiKey } from '~/services/apikeys'
import { invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { buildChinaConsoleCliApiHostArg } from '~/services/consoleApiHost'
import { sendOnboardingEvent } from '~/services/onboardingTracking'
import { sendEvent } from '~/services/tracking'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { buildInitCliCommand } from '~/utils/onboardingSetupMode'

type Platform = 'ios' | 'android'

interface Step {
  key: string
  title: string
  command?: string
  subtitle: string
  icon: Component
}

/** One Xcode variant from GET /build/variants (live from the builder). */
interface BuildVariant {
  id: string
  xcode_version: string
  backend?: 'mac' | 'fast'
  runners: number
  online: number
  default: boolean
}

interface PlatformBuildCounts {
  ios: number
  android: number
}

const props = withDefaults(defineProps<{
  onboarding: boolean
  appId: string
  platformBuildCounts?: PlatformBuildCounts
  canClose?: boolean
}>(), {
  canClose: true,
  platformBuildCounts: () => ({ ios: 0, android: 0 }),
})
const emit = defineEmits(['done', 'closeStep'])
const isLoading = ref(false)
const apiKeyError = ref(false)
const copiedStep = ref<number | null>(null)
let copiedStepTimer: ReturnType<typeof setTimeout> | undefined
const step = ref(0)
const clicked = ref(0)
const buildId = ref<string>()
const realtimeListener = ref(false)
const pollTimer = ref<number | null>(null)
let isPolling = false
const initialCount = ref<number | null>(null)
const selectedPlatform = ref<Platform>('ios')
// Dev-only scripted build: `?buildDemo=success|store|failure[&platform=android]`.
const route = useRoute()
const buildDemo = import.meta.env.DEV && typeof route.query.buildDemo === 'string' ? route.query.buildDemo : undefined
// The build being followed on the live page, once the CLI created it.
const liveBuild = ref<{ id: string, platform: Platform } | null>(buildDemo ? { id: '', platform: route.query.platform === 'android' ? 'android' : 'ios' } : null)
const apiKey = ref('[APIKEY]')
const apiKeyReady = computed(() => !isLoading.value && !apiKeyError.value && !!apiKey.value && apiKey.value !== '[APIKEY]')
const capgo = useConsole()
const main = useMainStore()
const { t } = useI18n()
const organizationStore = useOrganizationStore()
const dialogStore = useDialogV2Store()
// The AI agent card comes first unless the user last picked the manual way.
const { manualFirst, rememberSetupMethod } = useSetupMethodPreference()
const initialOnboarding = props.onboarding
const localCommand = buildChinaConsoleCliApiHostArg()

const platformBuildCounts = computed<PlatformBuildCounts>(() => ({
  ios: props.platformBuildCounts?.ios ?? 0,
  android: props.platformBuildCounts?.android ?? 0,
}))

const selectedPlatformLabel = computed(() => selectedPlatform.value === 'ios' ? t('build-platform-ios') : t('build-platform-android'))
const selectedPlatformDocsUrl = computed(() => `https://capgo.app/docs/cli/cloud-build/${selectedPlatform.value}/`)
const selectedPlatformHasBuilds = computed(() => platformBuildCounts.value[selectedPlatform.value] > 0)

const platformOptions = computed(() => [
  {
    value: 'ios' as const,
    label: t('build-platform-ios'),
    icon: IconApple,
    count: platformBuildCounts.value.ios,
  },
  {
    value: 'android' as const,
    label: t('build-platform-android'),
    icon: IconAndroid,
    count: platformBuildCounts.value.android,
  },
])

const setupStep = computed<Step>(() => {
  if (selectedPlatform.value === 'ios') {
    return {
      key: 'setup-ios',
      title: t('build-step-ios-setup-title'),
      command: buildInitCliCommand(apiKey.value, localCommand, 'ios'),
      subtitle: t('build-step-ios-setup-subtitle'),
      icon: IconSettings,
    }
  }

  return {
    key: 'setup-android',
    title: t('build-step-android-setup-title'),
    command: buildInitCliCommand(apiKey.value, localCommand, 'android'),
    subtitle: t('build-step-android-setup-subtitle'),
    icon: IconSettings,
  }
})

const MACHINE_VERSION_RE = /^\d{1,3}(?:\.\d{1,3}){0,2}$/

// Xcode variants the build machines report right now; '' = no pin (any available machine).
const buildVariants = ref<BuildVariant[]>([])
const selectedXcodeVersion = ref('')
const xcodeChoices = computed(() => {
  const byXcode = new Map<string, BuildVariant[]>()
  for (const variant of buildVariants.value)
    byXcode.set(variant.xcode_version, [...(byXcode.get(variant.xcode_version) ?? []), variant])
  return [...byXcode.entries()].map(([xcodeVersion, variants]) => ({
    xcodeVersion,
    label: [
      `Xcode ${xcodeVersion}`,
      // Only the Xcode matters to a build; the Fast builder is the one machine type worth naming.
      variants.some(variant => variant.backend === 'fast') ? t('build-variant-fast') : '',
      variants.some(variant => variant.online > 0) ? '' : t('build-variant-offline'),
      variants.some(variant => variant.default) ? t('build-variant-default') : '',
    ].filter(Boolean).join(' · '),
  }))
})

async function loadBuildVariants() {
  const { data, error } = await invokeCapgoApi<{ variants?: BuildVariant[] }>('build/variants?platform=ios', { method: 'GET', retries: 0 })
  if (error || !Array.isArray(data?.variants))
    return
  // The version is pasted into a shell command: keep only dotted numeric versions.
  buildVariants.value = data.variants.filter(variant => MACHINE_VERSION_RE.test(variant.xcode_version))
  if (selectedXcodeVersion.value && !buildVariants.value.some(variant => variant.xcode_version === selectedXcodeVersion.value))
    selectedXcodeVersion.value = ''
}
onMounted(() => {
  void loadBuildVariants()
})

const xcodeVersionArg = computed(() => selectedPlatform.value === 'ios' && selectedXcodeVersion.value ? ` --xcode-version ${selectedXcodeVersion.value}` : '')

const requestStep = computed<Step>(() => ({
  key: 'request-build',
  title: t('build-step-request-build'),
  command: `npx @capgo/cli@latest build request ${props.appId} -a ${apiKey.value} --platform ${selectedPlatform.value}${xcodeVersionArg.value}${localCommand}`,
  subtitle: t('build-step-request-subtitle-platform', { platform: selectedPlatformLabel.value }),
  icon: IconTerminal,
}))

const waitStep = computed<Step>(() => ({
  key: 'wait-for-build',
  title: t('build-step-wait'),
  command: '',
  subtitle: t('build-step-wait-subtitle'),
  icon: IconPlay,
}))

const steps = computed<Step[]>(() => {
  if (selectedPlatformHasBuilds.value)
    return [requestStep.value, waitStep.value]
  return [setupStep.value, requestStep.value, waitStep.value]
})

const waitStepIndex = computed(() => steps.value.length - 1)
const completedStepIndex = computed(() => steps.value.length)

function stepToName(stepNumber: number): string {
  if (stepNumber === completedStepIndex.value)
    return 'build-completed'
  return steps.value[stepNumber]?.key ?? 'unknown-step'
}

function setLog() {
  if (initialOnboarding && main.user?.id) {
    const orgId = organizationStore.currentOrganization?.gid
    if (orgId) {
      sendEvent({
        channel: 'onboarding-build',
        event: `onboarding-build-step-${stepToName(step.value)}`,
        org_id: orgId,
        tracking_version: 2,
      }).catch()
      sendOnboardingEvent(`user:onboarding-build-${stepToName(step.value)}`, { org_id: orgId })
    }
  }
}

function clearWatchers() {
  if (pollTimer.value !== null) {
    clearInterval(pollTimer.value)
    pollTimer.value = null
  }
}

// Bumped on every reset: discovery work started before it must not touch the new flow.
let flowGen = 0
// Last build opened on the live page: a later discovery returning it again is not a new build.
let lastShownBuildId: string | undefined

function resetFlow() {
  flowGen += 1
  clicked.value = 0
  step.value = 0
  realtimeListener.value = false
  initialCount.value = null
  buildId.value = undefined
  liveBuild.value = null
  clearWatchers()
}

// The live build failed: go back to the build command so the user can run it again.
function retryBuild() {
  // Keep the count that already includes the failed build: a retry run before the
  // wait step polls must still be seen as new.
  const baseline = initialCount.value
  resetFlow()
  initialCount.value = baseline
  step.value = steps.value.findIndex(s => s.key === requestStep.value.key)
  scrollToElement(`build_step_${step.value}`)
}

// Someone else (an AI agent or a teammate) requests the build: wait for it.
function waitForDelegatedBuild() {
  if (step.value >= waitStepIndex.value)
    return
  clicked.value = 0
  realtimeListener.value = false
  clearWatchers()
  step.value = waitStepIndex.value
  scrollToElement(`build_step_${waitStepIndex.value}`)
  setLog()
}

function selectPlatform(platform: Platform) {
  if (selectedPlatform.value === platform)
    return
  selectedPlatform.value = platform
}

function scrollToElement(id: string) {
  const el = document.getElementById(id)
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
}

async function copyToast(stepIndex: number, id: string, text?: string) {
  if (stepIndex > step.value || !text || !apiKeyReady.value)
    return
  if (step.value === 0)
    void rememberSetupMethod('manual')
  try {
    await navigator.clipboard.writeText(text)
    toast.success(t('copied-to-clipboard'))
    copiedStep.value = stepIndex
    if (copiedStepTimer)
      clearTimeout(copiedStepTimer)
    copiedStepTimer = setTimeout(() => {
      if (copiedStep.value === stepIndex)
        copiedStep.value = null
    }, 2000)
  }
  catch (err) {
    console.error('Failed to copy: ', err)
    dialogStore.openDialog({
      title: t('cannot-copy'),
      description: text,
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
      ],
    })
    await dialogStore.onDialogDismiss()
  }
  if (stepIndex !== step.value)
    return
  clicked.value += 1
  if (!realtimeListener.value || clicked.value === 3) {
    step.value += 1
    clicked.value = 0
    realtimeListener.value = false
    clearWatchers()
    scrollToElement(id)
    setLog()
  }
}

async function addNewApiKey() {
  const { data: claimsData } = await capgo.auth.getClaims()
  const userId = claimsData?.claims?.sub

  if (!userId) {
    console.log('Not logged in, cannot regenerate API key')
    return null
  }
  const { data, error } = await createDefaultApiKey(capgo, t('api-key'), {
    orgId: organizationStore.currentOrganization?.gid,
    appId: props.appId,
  })

  if (error)
    throw error

  return typeof data?.key === 'string' ? data.key : null
}

async function getKey(retry = true): Promise<void> {
  isLoading.value = true
  apiKeyError.value = false
  try {
    if (!main?.user?.id)
      return

    const existingKey = await findUsablePlainApiKey(capgo, main.user.id, organizationStore.currentOrganization?.gid, props.appId)
    if (existingKey) {
      apiKey.value = existingKey
    }
    else if (retry) {
      const createdKey = await addNewApiKey()
      if (createdKey)
        apiKey.value = createdKey
      else
        apiKeyError.value = true
    }
    else {
      apiKeyError.value = true
    }
  }
  catch (error) {
    console.error('Cannot load API key for build steps', error)
    apiKeyError.value = true
  }
  finally {
    isLoading.value = false
  }
}

async function getBuildRequestsCount(platform: Platform): Promise<number> {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId || !props.appId)
    return 0
  const { count, error } = await capgo
    .from('build_requests')
    .select('id', { count: 'exact', head: true })
    .eq('owner_org', orgId)
    .eq('app_id', props.appId)
    .eq('platform', platform)

  if (error)
    return 0
  return count ?? 0
}

async function getLatestBuildId(platform: Platform): Promise<string | undefined> {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId || !props.appId)
    return undefined
  const { data, error } = await capgo
    .from('build_requests')
    .select('id, created_at')
    .eq('owner_org', orgId)
    .eq('app_id', props.appId)
    .eq('platform', platform)
    .order('created_at', { ascending: false })
    .limit(1)

  if (error || !data || data.length === 0)
    return undefined
  return `${data[0].id}`
}

watch(selectedPlatform, resetFlow)
watch(() => props.appId, resetFlow)

watchEffect(async () => {
  if (step.value === waitStepIndex.value && !realtimeListener.value) {
    const platform = selectedPlatform.value
    const gen = flowGen
    realtimeListener.value = true
    await organizationStore.awaitInitialLoad()
    if (gen !== flowGen)
      return

    if (initialCount.value === null) {
      let count = 0
      try {
        count = await getBuildRequestsCount(platform)
      }
      catch {}
      if (gen !== flowGen)
        return
      initialCount.value = count
    }

    clearWatchers()

    pollTimer.value = window.setInterval(async () => {
      if (isPolling)
        return
      isPolling = true
      try {
        const current = await getBuildRequestsCount(platform)
        if (gen !== flowGen || !realtimeListener.value)
          return
        if (initialCount.value !== null && current > initialCount.value) {
          initialCount.value = current
          const latestId = await getLatestBuildId(platform)
          if (gen !== flowGen || !realtimeListener.value || (latestId && latestId === lastShownBuildId))
            return
          lastShownBuildId = latestId
          step.value += 1
          buildId.value = latestId ?? ''
          realtimeListener.value = false
          clearWatchers()
          setLog()
          if (latestId)
            liveBuild.value = { id: latestId, platform }
          else
            emit('done')
        }
      }
      catch (e) {
        console.warn('Polling build_requests failed', e)
      }
      finally {
        isPolling = false
      }
    }, 2000)
  }
})

watchEffect(async () => {
  await getKey()
})

onUnmounted(() => {
  clearWatchers()
  if (copiedStepTimer)
    clearTimeout(copiedStepTimer)
})
</script>

<template>
  <section class="overflow-y-auto pb-4 sm:pb-6">
    <!-- Rendered inside the Builds page, which already pads the content: no extra inset. -->
    <BuildLiveProgress
      v-if="liveBuild"
      class="px-4 sm:px-0"
      :app-id="appId"
      :build-id="liveBuild.id"
      :platform="liveBuild.platform"
      :demo="buildDemo"
      :closable="canClose"
      @retry="retryBuild"
      @close="emit('closeStep')"
      @done="emit('done')"
    />
    <div v-else class="flex w-full flex-col gap-6 px-4 sm:px-0">
      <header class="flex flex-col gap-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60 sm:p-6">
        <div class="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div class="flex min-w-0 gap-3">
            <button
              v-if="canClose"
              type="button"
              class="d-btn d-btn-ghost d-btn-square shrink-0 text-slate-600 dark:text-slate-200"
              :aria-label="t('button-back')"
              @click="emit('closeStep')"
            >
              <IconArrowLeft class="h-5 w-5" />
            </button>
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-3">
                <h2 class="text-2xl font-semibold text-slate-950 dark:text-white sm:text-3xl">
                  {{ t('build-setup-command-title') }}
                </h2>
              </div>
              <p class="mt-2 max-w-3xl text-sm leading-6 text-slate-600 dark:text-slate-300 sm:text-base">
                {{ t('build-setup-command-subtitle') }}
              </p>
            </div>
          </div>

          <a
            class="d-btn d-btn-outline min-h-11 shrink-0 gap-2 border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-100"
            :href="selectedPlatformDocsUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ t('build-docs-link', { platform: selectedPlatformLabel }) }}
            <IconExternalLink class="h-4 w-4" />
          </a>
        </div>

        <div class="grid gap-3 rounded-lg bg-slate-100 p-1 dark:bg-slate-800 sm:grid-cols-2">
          <button
            v-for="option in platformOptions"
            :key="option.value"
            type="button"
            class="flex min-h-12 items-center justify-between rounded-md px-4 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure-500"
            :class="selectedPlatform === option.value ? 'bg-white text-slate-950 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-slate-700/70'"
            @click="selectPlatform(option.value)"
          >
            <span class="flex items-center gap-3 font-medium">
              <component :is="option.icon" class="h-5 w-5" />
              {{ option.label }}
            </span>
            <span class="text-xs font-medium" :class="option.count > 0 ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'">
              {{ option.count > 0 ? t('build-platform-ready') : t('build-platform-needs-setup') }}
            </span>
          </button>
        </div>

        <label
          v-if="selectedPlatform === 'ios' && xcodeChoices.length > 0"
          class="block text-sm font-medium text-slate-700 dark:text-slate-200"
          data-test="build-xcode-variant"
        >
          {{ t('build-variant-label') }}
          <select
            v-model="selectedXcodeVersion"
            class="d-select mt-1 w-full rounded-lg border-slate-300 bg-white text-slate-950 dark:border-white/20 dark:bg-slate-900 dark:text-white"
          >
            <option value="">
              {{ t('build-variant-any') }}
            </option>
            <option v-for="choice in xcodeChoices" :key="choice.xcodeVersion" :value="choice.xcodeVersion">
              {{ choice.label }}
            </option>
          </select>
          <span class="mt-1 block text-xs font-normal text-slate-500 dark:text-slate-400">
            {{ t('build-variant-help') }}
          </span>
        </label>
      </header>

      <AiAgentTaskCard
        v-if="!manualFirst && step === 0"
        task="request-build"
        :app-id="appId"
        :platform="selectedPlatform"
        :xcode-version="selectedPlatform === 'ios' ? selectedXcodeVersion : undefined"
        or-separator="after"
        @copied="waitForDelegatedBuild"
      />

      <div class="flex flex-col gap-3">
        <article
          v-for="(s, i) in steps"
          :id="`build_step_${i}`"
          :key="s.key"
          class="rounded-xl border bg-white p-5 shadow-sm transition-opacity dark:bg-slate-800/60 sm:p-6"
          :class="step === i ? 'border-azure-500 dark:border-azure-500' : 'border-slate-200 opacity-60 dark:border-white/10'"
        >
          <div class="flex gap-4">
            <div
              class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white"
              :class="step === i ? 'bg-azure-500' : 'bg-slate-500 dark:bg-slate-700'"
            >
              <IconLoader v-if="step === waitStepIndex && i === waitStepIndex" class="h-5 w-5 animate-spin" />
              <IconCheckCircle v-else-if="step > i" class="h-5 w-5" />
              <component :is="s.icon" v-else class="h-5 w-5" />
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 class="text-base font-semibold text-slate-950 dark:text-white sm:text-lg">
                    {{ s.title }}
                  </h3>
                  <p class="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-300">
                    {{ s.subtitle }}
                  </p>
                </div>
                <span class="text-sm font-medium text-slate-500 dark:text-slate-400">
                  {{ i + 1 }} / {{ steps.length }}
                </span>
              </div>

              <div v-if="s.command && apiKeyError" role="alert" class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-400/40 dark:bg-amber-500/10 dark:text-amber-200" data-test="steps-build-apikey-error">
                <span>{{ t('app-onboarding-command-apikey-error') }}</span>
                <button type="button" class="d-btn d-btn-sm min-h-9 border-amber-400 bg-white text-amber-900 hover:bg-amber-100 dark:border-amber-400/40 dark:bg-slate-900 dark:text-amber-200" data-test="steps-build-apikey-retry" @click="getKey()">
                  {{ t('retry') }}
                </button>
              </div>
              <output v-else-if="s.command && !apiKeyReady" class="mt-4 flex items-center gap-2 rounded-lg bg-slate-950 p-4 text-sm text-slate-300">
                <IconLoader class="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                {{ t('app-onboarding-command-apikey-loading') }}
              </output>
              <button
                v-else-if="s.command"
                type="button"
                class="mt-4 flex w-full items-start gap-3 rounded-lg bg-slate-950 p-4 text-left text-sm text-orange-300 transition-colors hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-950 dark:hover:bg-slate-900 sm:text-base"
                :disabled="i > step"
                :aria-label="t('copy-command')"
                :data-test="`steps-build-copy-${i}`"
                @click="copyToast(i, `build_step_${i}`, s.command)"
              >
                <code class="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono leading-6">
                  {{ s.command }}
                </code>
                <IconCheck v-if="copiedStep === i" class="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
                <IconClipboard v-else class="mt-0.5 h-5 w-5 shrink-0 text-slate-300" aria-hidden="true" />
              </button>
            </div>
          </div>
        </article>
      </div>

      <AiAgentTaskCard
        v-if="manualFirst && step === 0"
        task="request-build"
        :app-id="appId"
        :platform="selectedPlatform"
        :xcode-version="selectedPlatform === 'ios' ? selectedXcodeVersion : undefined"
        or-separator="before"
        @copied="waitForDelegatedBuild"
      />

      <div v-if="step === 0" class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60 sm:p-6" data-test="build-invite-teammate">
        <TechnicalTeammateInviteCard
          analytics-channel="onboarding-build"
          :show-manual-setup-link="false"
          @success="waitForDelegatedBuild"
        />
      </div>
    </div>
  </section>
</template>
