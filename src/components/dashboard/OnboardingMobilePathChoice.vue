<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import IconArrowLeft from '~icons/lucide/arrow-left'
import IconClipboard from '~icons/lucide/clipboard'
import IconLaptop from '~icons/lucide/laptop'
import IconLoader from '~icons/lucide/loader-2'
import IconMailCheck from '~icons/lucide/mail-check'
import IconSparkles from '~icons/lucide/sparkles'
import AppOnboardingHeader from '~/components/dashboard/AppOnboardingHeader.vue'
import McpConnectCard from '~/components/McpConnectCard.vue'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { sendOnboardingEvent } from '~/services/onboardingTracking'
import { useMainStore } from '~/stores/main'
import { onboardingPrimaryButtonClass, onboardingSecondaryButtonClass } from '~/utils/onboardingButtonClasses'

type MobileScreen = 'choice' | 'desktop_handoff' | 'vibe_coded'

const emit = defineEmits<{ continueHere: [] }>()
const { t } = useI18n()
const main = useMainStore()
const screen = ref<MobileScreen>('choice')
const isSending = ref(false)
const email = computed(() => main.user?.email ?? main.auth?.email ?? '')
const steps = computed(() => [
  { id: 'name', label: t('unified-onboarding-step-about-you') },
  { id: 'mode', label: t('ai-onboarding-step-mode') },
])
const cardClass = 'd-btn d-btn-ghost h-auto min-h-32 w-full flex-col items-start justify-end gap-0 whitespace-normal rounded-xl border border-slate-200 bg-white p-5 text-left transition hover:border-primary-500/40 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:border-white/15 dark:bg-slate-950/90 dark:hover:border-white/30 dark:hover:bg-slate-900'

// The magic link signs the user in on the computer, where the console resumes the onboarding.
async function sendDesktopLink() {
  if (isSending.value || !email.value)
    return
  isSending.value = true
  try {
    const { error } = await requestConsoleCaptchaFallbackEmail(email.value, 'magic_link')
    sendOnboardingEvent('onboarding_desktop_handoff_email_requested', { status: error ? 'failed' : 'sent' })
    if (error) {
      toast.error(t('onboarding-mobile-email-failed'))
      return false
    }
    return true
  }
  finally {
    isSending.value = false
  }
}

async function choose(path: 'desktop_handoff' | 'vibe_coded' | 'this_phone') {
  if (isSending.value)
    return
  sendOnboardingEvent('onboarding_mobile_path_selected', { path })
  if (path === 'this_phone') {
    emit('continueHere')
    return
  }
  if (path === 'desktop_handoff' && !await sendDesktopLink())
    return
  screen.value = path
}

async function copyPrompt() {
  try {
    await navigator.clipboard.writeText(t('onboarding-mobile-vibe-prompt'))
    toast.success(t('onboarding-mobile-vibe-prompt-copied'))
    sendOnboardingEvent('onboarding_mobile_vibe_prompt_copied')
  }
  catch {
    toast.error(t('copy-fail'))
  }
}
</script>

<template>
  <section data-native-scroll class="onboarding-flow-shell onboarding-flow-app-creation h-full min-h-0 flex-1 overflow-y-auto bg-slate-50 px-4 py-6 sm:px-6 lg:px-8 dark:bg-slate-950" data-test="onboarding-mobile-path">
    <div class="onboarding-flow-content mx-auto w-full max-w-3xl space-y-6">
      <AppOnboardingHeader :title="t('onboarding-welcome-title')" :steps="steps" current-step-id="mode" />

      <div class="onboarding-intent-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95">
        <div v-if="screen === 'choice'" class="onboarding-intent-card-content space-y-6">
          <div>
            <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-title') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-subtitle') }}
            </p>
          </div>
          <div class="grid gap-3">
            <button type="button" :class="cardClass" :disabled="isSending" data-test="onboarding-mobile-path-vibe-coded" @click="choose('vibe_coded')">
              <span class="flex items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                <IconSparkles class="h-5 w-5 text-primary-500" aria-hidden="true" />
                {{ t('onboarding-mobile-vibe-label') }}
              </span>
              <span class="mt-1 block text-sm font-normal leading-6 text-slate-600 dark:text-slate-300">
                {{ t('onboarding-mobile-vibe-desc') }}
              </span>
            </button>
            <button type="button" :class="cardClass" :disabled="isSending" data-test="onboarding-mobile-path-desktop-handoff" @click="choose('desktop_handoff')">
              <span class="flex items-center gap-2 text-base font-semibold text-slate-950 dark:text-white">
                <IconLoader v-if="isSending" class="h-5 w-5 animate-spin text-slate-500" aria-hidden="true" />
                <IconLaptop v-else class="h-5 w-5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                {{ t('onboarding-mobile-desktop-label') }}
              </span>
              <span class="mt-1 block text-sm font-normal leading-6 text-slate-600 dark:text-slate-300">
                {{ t('onboarding-mobile-desktop-desc') }}
              </span>
            </button>
          </div>
          <button type="button" class="d-btn d-btn-ghost d-btn-sm px-0 text-sm font-medium text-slate-500 hover:bg-transparent hover:text-slate-950 dark:text-slate-400 dark:hover:text-white" :disabled="isSending" data-test="onboarding-mobile-path-this-phone" @click="choose('this_phone')">
            {{ t('onboarding-mobile-continue-here') }}
          </button>
        </div>

        <div v-else-if="screen === 'desktop_handoff'" class="onboarding-intent-card-content space-y-6" data-test="onboarding-mobile-desktop-sent">
          <div>
            <span class="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-500/10 text-primary-500 dark:bg-primary-500/25 dark:text-slate-300">
              <IconMailCheck class="h-6 w-6" aria-hidden="true" />
            </span>
            <h2 class="mt-4 text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-desktop-sent-title') }}
            </h2>
            <p class="mt-2 break-words text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-desktop-sent-desc', { email }) }}
            </p>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-desktop-sent-hint') }}
            </p>
          </div>
          <div class="flex flex-col gap-3">
            <button type="button" class="d-btn min-h-12" :class="onboardingSecondaryButtonClass" :disabled="isSending" data-test="onboarding-mobile-desktop-resend" @click="sendDesktopLink().then(sent => sent && toast.success(t('onboarding-mobile-email-resent')))">
              <IconLoader v-if="isSending" class="h-4 w-4 animate-spin" />
              {{ t('onboarding-mobile-resend') }}
            </button>
            <button type="button" class="d-btn d-btn-ghost d-btn-sm text-sm font-medium text-slate-500 dark:text-slate-400" @click="screen = 'choice'">
              <IconArrowLeft class="h-4 w-4" aria-hidden="true" />
              {{ t('button-back') }}
            </button>
          </div>
        </div>

        <div v-else class="onboarding-intent-card-content space-y-6" data-test="onboarding-mobile-vibe-coded">
          <div>
            <h2 class="text-2xl font-semibold text-slate-950 dark:text-white">
              {{ t('onboarding-mobile-vibe-title') }}
            </h2>
            <p class="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-300">
              {{ t('onboarding-mobile-vibe-subtitle') }}
            </p>
          </div>
          <ol class="space-y-4 text-sm leading-6 text-slate-700 dark:text-slate-200">
            <li>
              <span class="font-semibold text-slate-950 dark:text-white">1. {{ t('onboarding-mobile-vibe-step-github') }}</span>
              <span class="block text-slate-600 dark:text-slate-300">{{ t('onboarding-mobile-vibe-step-github-desc') }}</span>
            </li>
            <li class="space-y-3">
              <span class="block">
                <span class="font-semibold text-slate-950 dark:text-white">2. {{ t('onboarding-mobile-vibe-step-connector') }}</span>
                <span class="block text-slate-600 dark:text-slate-300">{{ t('onboarding-mobile-vibe-step-connector-desc') }}</span>
              </span>
              <McpConnectCard />
            </li>
            <li class="space-y-3">
              <span class="block">
                <span class="font-semibold text-slate-950 dark:text-white">3. {{ t('onboarding-mobile-vibe-step-ask') }}</span>
                <span class="block text-slate-600 dark:text-slate-300">{{ t('onboarding-mobile-vibe-step-ask-desc') }}</span>
              </span>
              <blockquote class="rounded-xl border border-slate-200 bg-slate-50 p-4 text-slate-800 dark:border-white/15 dark:bg-slate-950 dark:text-slate-100">
                {{ t('onboarding-mobile-vibe-prompt') }}
              </blockquote>
              <button type="button" class="d-btn min-h-12 w-full" :class="onboardingPrimaryButtonClass" data-test="onboarding-mobile-vibe-copy-prompt" @click="copyPrompt">
                <IconClipboard class="h-4 w-4" aria-hidden="true" />
                {{ t('onboarding-mobile-vibe-copy-prompt') }}
              </button>
            </li>
          </ol>
          <button type="button" class="d-btn d-btn-ghost d-btn-sm text-sm font-medium text-slate-500 dark:text-slate-400" @click="screen = 'choice'">
            <IconArrowLeft class="h-4 w-4" aria-hidden="true" />
            {{ t('button-back') }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
