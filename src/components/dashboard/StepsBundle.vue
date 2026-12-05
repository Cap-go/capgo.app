<script setup lang="ts">
import { computed, onUnmounted, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import arrowBack from '~icons/ion/arrow-back?width=2em&height=2em'
import IconCopy from '~icons/ion/copy-outline'
import IconCheck from '~icons/lucide/check'
import IconLoader from '~icons/lucide/loader-2'
import AiAgentTaskCard from '~/components/dashboard/AiAgentTaskCard.vue'
import InviteTeammateModal from '~/components/dashboard/InviteTeammateModal.vue'
import { useSetupMethodPreference } from '~/composables/useSetupMethodPreference'
import { createDefaultApiKey, findUsablePlainApiKey } from '~/services/apikeys'
import { useConsole } from '~/services/console'
import { buildChinaConsoleCliApiHostArg } from '~/services/consoleApiHost'
import { sendOnboardingEvent } from '~/services/onboardingTracking'
import { sendEvent } from '~/services/tracking'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'

const props = defineProps<{
  onboarding: boolean
  appId: string
}>()
const emit = defineEmits(['done', 'closeStep'])
const displayStore = useDisplayStore()
const isLoading = ref(false)
const apiKeyError = ref(false)
const apiKey = ref<string | null>(null)
const copiedStep = ref<number | null>(null)
let copiedStepTimer: ReturnType<typeof setTimeout> | undefined
const step = ref(0)
const clicked = ref(0)
const latestBundleId = ref<string>()
const realtimeListener = ref(false)
const pollTimer = ref<number | null>(null)
let isPolling = false
const initialCount = ref<number | null>(null)
const capgo = useConsole()
const main = useMainStore()
const { t } = useI18n()
const organizationStore = useOrganizationStore()
const dialogStore = useDialogV2Store()
// The AI agent card comes first unless the user last picked the manual way.
const { manualFirst, rememberSetupMethod } = useSetupMethodPreference()

interface Step {
  title: string
  command?: string
  subtitle: string
}

const localCommand = buildChinaConsoleCliApiHostArg()
const apiKeyReady = computed(() => !isLoading.value && !apiKeyError.value && !!apiKey.value)
const steps = computed<Step[]>(() => [
  {
    title: t('add-another-bundle'),
    command: apiKey.value ? `bunx @capgo/cli@latest bundle upload -a ${apiKey.value}${localCommand}` : '',
    subtitle: t('onboarding-bundle-cli-why'),
  },
  {
    title: t('discover-your-bundle'),
    command: '',
    subtitle: t('this-page-will-self-'),
  },
])
const inviteModalRef = ref<InstanceType<typeof InviteTeammateModal> | null>(null)

function stepToName(stepNumber: number): string {
  switch (stepNumber) {
    case 0:
      return 'copy-command'
    case 1:
      return 'wait-for-bundle'
    case 2:
      return 'discover-your-bundle'
    default:
      return 'unknown-step'
  }
}

function setLog() {
  console.log('setLog', props.onboarding, main.user?.id, step.value)
  if (props.onboarding && main.user?.id) {
    const orgId = organizationStore.currentOrganization?.gid
    if (orgId) {
      sendEvent({
        channel: 'onboarding-bundle',
        event: `onboarding-bundle-step-${stepToName(step.value)}`,
        org_id: orgId,
        tracking_version: 2,
      }).catch()
      sendOnboardingEvent(`user:onboarding-bundle-${stepToName(step.value)}`, { org_id: orgId })
    }
  }
  if (step.value === 2) {
    emit('done')
  }
}

function clearWatchers() {
  if (pollTimer.value !== null) {
    console.log('clear poll timer', pollTimer.value)
    clearInterval(pollTimer.value)
    pollTimer.value = null
  }
}

function scrollToElement(id: string) {
  // Get the element with the id
  const el = document.getElementById(id)
  console.log('el', el)
  if (el) {
    // Use el.scrollIntoView() to instantly scroll to the element
    el.scrollIntoView({ behavior: 'smooth' })
  }
}

async function copyToast(stepIndex: number, id: string, text?: string) {
  if (stepIndex > step.value || !text || !apiKeyReady.value)
    return
  if (step.value === 0)
    void rememberSetupMethod('manual')
  try {
    await navigator.clipboard.writeText(text)
    console.log('displayStore.messageToast', displayStore.messageToast)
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
    // Display a modal with the copied key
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
        await getKey(false)
    }
    else {
      apiKeyError.value = true
    }
  }
  catch (error) {
    console.error('Cannot load API key for bundle steps', error)
    apiKeyError.value = true
  }
  finally {
    isLoading.value = false
  }
}

async function getVersionsCount(): Promise<number> {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId || !props.appId)
    return 0
  const { count, error } = await capgo
    .from('app_versions')
    .select('id', { count: 'exact', head: true })
    .eq('owner_org', orgId)
    .eq('app_id', props.appId)
    .eq('deleted', false)

  if (error)
    return 0
  return count ?? 0
}

async function getLatestVersionId(): Promise<string | undefined> {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId || !props.appId)
    return undefined
  const { data, error } = await capgo
    .from('app_versions')
    .select('id, created_at')
    .eq('owner_org', orgId)
    .eq('app_id', props.appId)
    .eq('deleted', false)
    .order('created_at', { ascending: false })
    .limit(1)

  if (error || !data || data.length === 0)
    return undefined
  return `${data[0].id}`
}

function openInviteDialog() {
  inviteModalRef.value?.openDialog()
}

// Someone else (a teammate or an AI agent) uploads the bundle: wait for it.
function waitForDelegatedUpload() {
  if (step.value !== 0)
    return
  step.value += 1
  clicked.value = 0
  realtimeListener.value = false
  clearWatchers()
  scrollToElement('step_card_1')
  setLog()
}

watchEffect(async () => {
  if (step.value === 1 && !realtimeListener.value) {
    console.log('watch app change step 1 via polling')
    realtimeListener.value = true
    await organizationStore.awaitInitialLoad()

    try {
      initialCount.value = await getVersionsCount()
    }
    catch {
      initialCount.value = 0
    }

    clearWatchers()

    pollTimer.value = window.setInterval(async () => {
      if (isPolling)
        return
      isPolling = true
      try {
        const current = await getVersionsCount()
        if (initialCount.value !== null && current > initialCount.value) {
          // Stop polling once the upload is seen, so the step advances exactly once.
          initialCount.value = current
          clearWatchers()
          const latestId = await getLatestVersionId()
          if (step.value !== 1)
            return
          step.value += 1
          latestBundleId.value = latestId ?? ''
          setLog()
        }
      }
      catch (e) {
        console.warn('Polling app_versions failed', e)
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
  <section class="overflow-y-auto py-12 h-full sm:py-16 lg:py-20 max-h-fit bg-slate-100 dark:bg-slate-900">
    <div class="px-4 mx-auto max-w-7xl sm:px-6 lg:px-8">
      <div class="flex justify-items-center items-center place-content-center">
        <button v-if="!onboarding" type="button" class="mr-6 d-btn d-btn-outline" :aria-label="t('go-back')" @click="emit('closeStep')">
          <arrowBack />
        </button>
        <div v-if="props.onboarding" class="text-center">
          <h2 class="text-3xl font-bold text-gray-900 sm:text-4xl xl:text-5xl dark:text-gray-50 font-pj">
            {{ t('feel-magic-of-capgo') }} Capgo !
          </h2>
          <p class="mx-auto mt-6 text-lg font-normal text-gray-600 dark:text-gray-200 font-pj">
            {{ t('add-your-first-bundle') }}
          </p>
          <p class="mx-auto mt-2 font-normal font-pj text-muted-blue-300 dark:text-muted-blue-50">
            {{ t('pro-tip-you-can-copy') }} <span class="text-pumpkin-orange-900">{{ t('commands') }}</span> {{ t('by-clicking-on-them') }}
          </p>
        </div>

        <div v-else class="text-center">
          <h2 class="text-3xl font-bold text-gray-900 sm:text-4xl xl:text-5xl dark:text-gray-50 font-pj">
            {{ t('add-another-bundle') }}
          </h2>
        </div>
      </div>
      <div class="mx-auto mt-12 max-w-6xl sm:px-10">
        <AiAgentTaskCard v-if="!manualFirst && step === 0" class="mb-6" task="upload-bundle" :app-id="appId" or-separator="after" @copied="waitForDelegatedUpload" />
        <template v-for="(s, i) in steps" :key="i">
          <div v-if="i > 0" class="mx-auto w-1 h-10 bg-gray-200" :class="[step !== i ? 'opacity-30' : '']" />

          <div :id="`step_card_${i}`" :class="[step !== i ? 'opacity-60' : '']" class="overflow-hidden relative p-5 bg-white rounded-2xl dark:border dark:border-gray-200">
            <div class="flex gap-6 items-start">
              <div class="inline-flex justify-center items-center w-14 h-14 text-xl font-bold text-white rounded-xl shrink-0 font-pj bg-muted-blue-800">
                <template v-if="i + 1 !== steps.length">
                  {{ i + 1 }}
                </template>
                <template v-else-if="step === 1 && i === 1">
                  <div class="flex justify-center">
                    <IconLoader class="w-10 h-10 text-blue-500 animate-spin" />
                  </div>
                </template>
                <template v-else>
                  🚀
                </template>
              </div>
              <div class="flex-1 min-w-0">
                <div class="text-xl font-medium text-gray-900 font-pj">
                  {{ s.title }}<br>
                  <span class="text-sm">{{ s.subtitle }}</span>
                </div>
                <div v-if="i === 0 && apiKeyError" role="alert" class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" data-test="steps-bundle-apikey-error">
                  <span>{{ t('app-onboarding-command-apikey-error') }}</span>
                  <button type="button" class="d-btn d-btn-sm min-h-9 border-amber-400 bg-white text-amber-900 hover:bg-amber-100" data-test="steps-bundle-apikey-retry" @click="getKey()">
                    {{ t('retry') }}
                  </button>
                </div>
                <output v-else-if="i === 0 && !apiKeyReady" class="mt-4 flex items-center gap-2 rounded-lg bg-black p-5 text-sm text-slate-300">
                  <IconLoader class="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  {{ t('app-onboarding-command-apikey-loading') }}
                </output>
                <button
                  v-else-if="s.command"
                  type="button"
                  class="relative block w-full p-5 pr-16 mt-4 text-left bg-black rounded-lg cursor-pointer group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-azure-500 disabled:cursor-not-allowed disabled:opacity-60"
                  :disabled="i > step"
                  :aria-label="t('copy-command')"
                  :data-test="`steps-bundle-copy-${i}`"
                  @click="copyToast(i, `step_card_${i + 1}`, s.command)"
                >
                  <code :id="`step_command_${i}`" class="block text-xl whitespace-pre-wrap break-all text-pumpkin-orange-700">
                    {{ s.command }}
                  </code>
                  <IconCheck v-if="copiedStep === i" class="absolute top-5 right-5 w-6 h-6 text-emerald-400" aria-hidden="true" />
                  <IconCopy v-else class="absolute top-5 right-5 w-6 h-6 text-muted-blue-300 group-hover:text-white" aria-hidden="true" />
                </button>
                <br v-if="i === 0">
              </div>
            </div>
            <div v-if="i === 0" class="pt-6 border-t border-gray-200">
              <AiAgentTaskCard v-if="manualFirst" class="mb-6" task="upload-bundle" :app-id="appId" @copied="waitForDelegatedUpload" />
              <h3 class="text-lg font-semibold text-gray-900 font-pj">
                {{ t('onboarding-invite-option-title') }}
              </h3>
              <p class="mt-2 text-sm text-gray-600">
                {{ t('onboarding-invite-option-subtitle') }}
              </p>
              <button
                type="button"
                class="d-btn d-btn-outline mt-4"
                @click="openInviteDialog"
              >
                {{ t('onboarding-invite-option-cta') }}
              </button>
            </div>
          </div>
        </template>
      </div>
    </div>
  </section>
  <InviteTeammateModal ref="inviteModalRef" invite-kind="technical" @success="waitForDelegatedUpload" />
</template>
