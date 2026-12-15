<script setup lang="ts">
import type { Json } from '~/types/database.types'
import type { OnboardingDevelopmentEnvironment } from '~/utils/onboardingProgressAnalytics'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import AppOnboardingHeader from '~/components/dashboard/AppOnboardingHeader.vue'
import AppOnboardingPageFrame from '~/components/dashboard/AppOnboardingPageFrame.vue'
import { developmentEnvironmentOptions } from '~/components/dashboard/onboardingDevelopmentEnvironmentOptions'
import OnboardingToolPattern from '~/components/dashboard/OnboardingToolPattern.vue'
import OnboardingProfile from '~/components/OnboardingProfile.vue'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import { getLocalConfig } from '~/services/console'
import { mergeUserOnboardingProgress, replaceUserOnboardingWithRetry, serializeUserOnboardingWrite } from '~/services/userOnboardingWriteQueue'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { shouldShowMobileOnboardingPath } from '~/utils/mobileOnboarding'
import { onboardingPrimaryButtonClass } from '~/utils/onboardingButtonClasses'
import { canEditInitialOnboardingName, consumeProfileOnboardingHandoff, hasCompletedInitialOnboardingProfile, initialProfileOnboardingProgressSteps, initialProfileOnboardingSteps, isCurrentBrowserPhone, needsInitialOnboardingName, PROFILE_ONBOARDING_HANDOFF_KEY, readProfileDevelopmentEnvironment } from '~/utils/onboardingProfile'
import { createOnboardingDetailsFieldDebouncer, createOnboardingProgressTracker, createOnboardingTelemetryIdentity, PROFILE_ONBOARDING_ANALYTICS_VERSION } from '~/utils/onboardingProgressAnalytics'
import { openOnboardingResumeDialog } from '~/utils/onboardingResumeDialog'
import { initialOnboardingSetupScreen } from '~/utils/onboardingSetupMode'
import { validateRedirectPath } from '~/utils/safeRedirect'

const main = useMainStore()
const dialogStore = useDialogV2Store()
const initialUserId = main.user?.id
const initialAuthGeneration = main.authGeneration
const organizationStore = useOrganizationStore()
const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const profileForm = ref<InstanceType<typeof OnboardingProfile> | null>(null)
const isSaving = ref(false)
const isLoggingOut = ref(false)
const onboarding = main.user?.onboarding
const savedOnboarding = onboarding && typeof onboarding === 'object' && !Array.isArray(onboarding) ? onboarding : {}
const savedDraft = savedOnboarding.profile_draft
const developmentEnvironment = ref(readProfileDevelopmentEnvironment(savedOnboarding))
const isEditingProfile = computed(() => route.query.edit === '1' && canEditInitialOnboardingName(main.user, organizationStore.hasOrganizations))
const hasSavedDraft = Boolean(savedDraft && typeof savedDraft === 'object' && !Array.isArray(savedDraft))
const targetPath = computed(() => validateRedirectPath(typeof route.query.to === 'string' ? route.query.to : '', '/onboarding/app', { blockedPrefixes: ['/onboarding/name'] }))
const targetQuery = computed(() => router.resolve(targetPath.value).query)
const explicitTargetResume = computed(() => typeof targetQuery.value.resume === 'string' || typeof targetQuery.value.step === 'string')
const isNewOrgTarget = computed(() => targetQuery.value.new_org === '1')
const nextSetupScreen = computed(() => initialOnboardingSetupScreen({
  onboarding: main.user?.onboarding,
  newOrganization: isNewOrgTarget.value,
  resuming: explicitTargetResume.value,
}))
// Before the AI-or-manual choice, show the steps of the screen that comes next.
const showsSetupChoiceNext = computed(() => !targetPath.value.startsWith('/onboarding/organization') && nextSetupScreen.value !== 'manual')
const isPhone = isCurrentBrowserPhone()
const showsMobileChoiceNext = computed(() => showsSetupChoiceNext.value && shouldShowMobileOnboardingPath({
  onboarding: main.user?.onboarding,
  explicitResume: explicitTargetResume.value,
  isNewOrganization: isNewOrgTarget.value,
  setupScreen: nextSetupScreen.value,
  isPhone,
}))
const progressSteps = computed(() => {
  if (showsMobileChoiceNext.value) {
    return [
      { id: 'name', label: t('unified-onboarding-step-about-you') },
      { id: 'mode', label: t('ai-onboarding-step-mode') },
    ]
  }
  if (showsSetupChoiceNext.value) {
    return [
      { id: 'name', label: t('unified-onboarding-step-about-you') },
      { id: 'mode', label: t('ai-onboarding-step-mode') },
      { id: 'plan', label: t('ai-onboarding-step-plan') },
      { id: 'agent', label: t('ai-onboarding-step-agent') },
    ]
  }
  return initialProfileOnboardingProgressSteps(main.user?.onboarding)
    .filter(step => !targetPath.value.startsWith('/onboarding/organization') || step.id === 'name' || step.id === 'organization')
    .map(step => ({ id: step.id, label: t(step.labelKey) }))
})
const profileHandoff = consumeProfileOnboardingHandoff(window.history)
// Signup opens straight on About you; only saved names or an edit of a completed profile offer the resume choice.
const skipInitialNameOnMount = !isEditingProfile.value && !needsInitialOnboardingName(main.user, organizationStore.hasOrganizations, { isPhone })
const hasSavedProfile = hasSavedDraft || hasCompletedInitialOnboardingProfile(main.user?.onboarding)
let resumed = (hasSavedDraft || (isEditingProfile.value && hasSavedProfile)) && !profileHandoff && !skipInitialNameOnMount
const resumePending = ref(resumed)
const identity = createOnboardingTelemetryIdentity({ continueFrom: profileHandoff, flow: 'pre_org', onboardingVersion: () => PROFILE_ONBOARDING_ANALYTICS_VERSION, apiHost: getLocalConfig().apiHost })
const analyticsSteps = targetPath.value.startsWith('/onboarding/organization') ? ['name', 'organization'] as const : initialProfileOnboardingSteps(main.user?.onboarding, false)
let tracker: ReturnType<typeof createOnboardingProgressTracker> | undefined
let disposed = false
const fields = createOnboardingDetailsFieldDebouncer((event, step, properties) => tracker?.trackDetailsEvent(event, step, properties), 500)

function trackField(field: 'first_name' | 'last_name' | 'company_name', value: string) {
  fields.schedule(`onboarding_${field}_entered`, field, 'name', value)
}

function toggleDevelopmentEnvironment(value: OnboardingDevelopmentEnvironment) {
  developmentEnvironment.value = developmentEnvironment.value === value ? null : value
  if (developmentEnvironment.value)
    tracker?.trackStepEvent('onboarding_development_environment_selected', 'name', { development_environment: value })
}

async function persistProfileProgress(patch: Record<string, Json> | ((current: Json) => Json)) {
  const userId = initialUserId
  if (!userId || main.user?.id !== userId || main.authGeneration !== initialAuthGeneration)
    return false
  const authGeneration = initialAuthGeneration
  return serializeUserOnboardingWrite(userId, async () => {
    const isCurrentUser = () => !disposed && main.user?.id === userId && main.authGeneration === authGeneration
    if (!isCurrentUser())
      return false
    const result = await replaceUserOnboardingWithRetry(userId, main.user!.onboarding, current => typeof patch === 'function'
      ? patch(current)
      : ({
          ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}),
          ...patch,
        }), isCurrentUser)
    if (result.status !== 'persisted' || !isCurrentUser())
      return false
    main.user = { ...main.user!, onboarding: result.onboarding }
    return true
  })
}

async function continueAfterName() {
  if (isSaving.value || !profileForm.value?.isValid)
    return
  const usedFastProfile = Boolean(profileForm.value.isFastProfileMode ?? isPhone)
  isSaving.value = true
  try {
    if (!await profileForm.value.save())
      return
    let confirmed = false
    try {
      // Keep the wizard's saved answer in sync, or resuming the wizard restores the previous one.
      confirmed = await persistProfileProgress((current) => {
        const { development_environment: _previous, profile_fast_mode: _previousFastMode, ...rest } = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
        return {
          ...rest,
          profile_completed_at: new Date().toISOString(),
          ...(usedFastProfile ? { profile_fast_mode: true } : {}),
          profile_development_environment: developmentEnvironment.value,
          ...(developmentEnvironment.value ? { development_environment: developmentEnvironment.value } : {}),
        }
      })
    }
    catch (error) {
      console.warn('Cannot confirm profile onboarding', error)
    }
    if (!confirmed) {
      tracker?.trackStepEvent('onboarding_profile_save_failed', 'name')
      toast.error(t('account-error'))
      return
    }
    fields.dispose()
    tracker?.trackStepEvent('onboarding_profile_saved', 'name')
    const completedDevelopmentEnvironment = developmentEnvironment.value ?? (showsMobileChoiceNext.value ? undefined : 'skipped')
    tracker?.completeStep('name', {
      ...(completedDevelopmentEnvironment ? { developmentEnvironment: completedDevelopmentEnvironment } : {}),
      nextStep: targetPath.value.startsWith('/onboarding/organization') ? 'organization' : 'intent',
    })
    const destination = router.resolve(targetPath.value)
    await router.replace({ path: destination.path, query: destination.query, hash: destination.hash, state: { [PROFILE_ONBOARDING_HANDOFF_KEY]: { attemptId: identity.attemptId, runId: identity.runId } } })
  }
  finally {
    isSaving.value = false
  }
}

async function logout() {
  if (isLoggingOut.value || isSaving.value)
    return
  isLoggingOut.value = true
  try {
    await main.logout()
    await router.replace('/login')
  }
  catch (error) {
    console.error('Failed to log out from name onboarding', error)
    toast.error(t('cannot-sign-off'))
  }
  finally {
    isLoggingOut.value = false
  }
}

function visibilityChanged() {
  tracker?.trackVisibilityChange(document.visibilityState)
}

async function restartProfileOnboarding() {
  try {
    if (await persistProfileProgress(current => mergeUserOnboardingProgress({ onboarding_attempt_id: identity.attemptId, last_run_id: identity.runId }, current, { clearIntent: true, clearProfileDraft: true })))
      return true
  }
  catch (error) {
    console.warn('Cannot restart profile onboarding', error)
  }
  toast.error(t('account-error'))
  return false
}

async function resumeSavedProfile() {
  identity.prepareResumeCandidate({
    onboardingAttemptId: typeof savedOnboarding.onboarding_attempt_id === 'string' ? savedOnboarding.onboarding_attempt_id : undefined,
    lastRunId: typeof savedOnboarding.last_run_id === 'string' ? savedOnboarding.last_run_id : undefined,
    savedStep: 'name',
    steps: analyticsSteps,
  })
  const dismissal = openOnboardingResumeDialog(dialogStore, t, {
    id: 'onboarding-profile-resume',
    onRestart: restartProfileOnboarding,
  })
  identity.recordResumeDialogViewed()
  await dismissal
  if (disposed || main.user?.id !== initialUserId || main.authGeneration !== initialAuthGeneration)
    return false
  if (dialogStore.lastButtonRole === 'onboarding-resume-restart') {
    identity.recordResumeRestarted()
    resumed = false
    if (isEditingProfile.value) {
      const { edit: _edit, ...query } = route.query
      await router.replace({ path: '/onboarding/name', query })
    }
  }
  else if (dialogStore.lastButtonRole === 'onboarding-resume-continue') {
    identity.recordResumeContinued()
  }
  else {
    return false
  }
  resumePending.value = false
  return true
}

onMounted(async () => {
  if (skipInitialNameOnMount || (!isEditingProfile.value && !needsInitialOnboardingName(main.user, organizationStore.hasOrganizations, { isPhone }))) {
    await router.replace(targetPath.value)
    return
  }
  if (resumePending.value && !await resumeSavedProfile())
    return
  tracker = createOnboardingProgressTracker({ flow: 'pre_org', onboardingVersion: () => PROFILE_ONBOARDING_ANALYTICS_VERSION, resumed, steps: analyticsSteps, apiHost: getLocalConfig().apiHost, onboardingAttemptId: identity.attemptId, onboardingRunId: identity.runId })
  tracker.viewStep('name', isEditingProfile.value ? 'intent' : undefined)
  document.addEventListener('visibilitychange', visibilityChanged)
  try {
    await persistProfileProgress({ onboarding_attempt_id: identity.attemptId, last_run_id: identity.runId })
  }
  catch (error) {
    console.warn('Cannot persist profile onboarding identity', error)
  }
})

onBeforeUnmount(() => {
  disposed = true
  if (resumePending.value && dialogStore.dialogOptions.id === 'onboarding-profile-resume')
    void dialogStore.closeDialog()
  fields.dispose()
  document.removeEventListener('visibilitychange', visibilityChanged)
})
</script>

<template>
  <AppOnboardingPageFrame :is-logging-out="isLoggingOut" :disabled="isSaving || resumePending" @logout="logout">
    <section v-if="!resumePending && !skipInitialNameOnMount" class="onboarding-flow-shell onboarding-flow-app-creation onboarding-flow-details-name h-full min-h-0 flex-1 overflow-y-auto bg-slate-50 px-4 py-6 sm:px-6 lg:px-8 dark:bg-slate-950">
      <div class="onboarding-flow-content mx-auto w-full max-w-3xl space-y-6">
        <AppOnboardingHeader :title="t('onboarding-welcome-title')" :steps="progressSteps" current-step-id="name" />
        <form class="onboarding-details-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 dark:border-white/15 dark:bg-slate-900/95" data-test="onboarding-name-step" @submit.prevent="continueAfterName">
          <div class="onboarding-details-card-content space-y-6">
            <div class="onboarding-details-heading">
              <p class="text-sm font-semibold text-primary-500 dark:text-slate-300">
                {{ t('onboarding-name-kicker') }}
              </p>
              <h2 class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
                {{ t('unified-onboarding-step-about-you') }}
              </h2>
              <p class="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
                {{ t('onboarding-name-description') }}
              </p>
            </div>
            <OnboardingProfile ref="profileForm" initial :fast-mode="isPhone" :disabled="isSaving" @field-input="trackField" @save-failed="tracker?.trackStepEvent('onboarding_profile_save_failed', 'name')" />
            <fieldset v-if="!showsMobileChoiceNext" :disabled="isSaving" data-test="onboarding-name-development-environment">
              <legend class="text-sm font-medium text-slate-800 dark:text-slate-200">
                {{ t('organization-onboarding-development-environment-question') }}
                <span class="font-normal text-slate-500 dark:text-slate-400">({{ t('optional').toLowerCase() }})</span>
              </legend>
              <div class="mt-2 grid gap-3 sm:grid-cols-2">
                <button v-for="option in developmentEnvironmentOptions" :key="option.value" type="button" class="d-btn d-btn-ghost group relative h-auto min-h-20 w-full items-end justify-start overflow-hidden whitespace-normal rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900" :class="developmentEnvironment === option.value ? 'border-primary-500 bg-slate-100 text-slate-950 ring-2 ring-primary-500/15 hover:border-primary-500 hover:bg-slate-100 dark:border-primary-500/80 dark:bg-primary-500/25 dark:text-white dark:ring-primary-500/30 dark:hover:bg-primary-500/30' : 'border-slate-200 bg-white text-slate-700 hover:border-primary-500/40 hover:bg-slate-50 hover:text-slate-950 dark:border-white/15 dark:bg-slate-950/90 dark:text-slate-200 dark:hover:border-white/30 dark:hover:bg-slate-900 dark:hover:text-white'" :data-test="`onboarding-name-development-environment-${option.value}`" :aria-pressed="developmentEnvironment === option.value" @click="toggleDevelopmentEnvironment(option.value)">
                  <OnboardingToolPattern v-if="option.icons.length" :icons="option.icons" :muted="option.muted" />
                  <span class="relative z-10 min-w-0">
                    <span class="block text-sm font-semibold text-slate-950 dark:text-white">{{ t(`organization-onboarding-development-environment-option-${option.value}-label`) }}</span>
                    <span v-if="option.hasDescription" class="mt-1 block text-xs leading-5 text-slate-600 dark:text-slate-300">{{ t(`organization-onboarding-development-environment-option-${option.value}-desc`) }}</span>
                  </span>
                </button>
              </div>
            </fieldset>
            <p class="text-xs leading-5 text-slate-500 dark:text-slate-400" data-test="onboarding-required-legend">
              <span class="text-red-500" aria-hidden="true">*</span> {{ t('onboarding-required-legend') }}
            </p>
            <div class="onboarding-details-actions flex flex-col-reverse gap-3 border-t max-sm:bg-white max-sm:dark:bg-slate-900 border-slate-200 pt-6 sm:flex-row sm:items-center sm:justify-end dark:border-white/15">
              <button type="submit" class="d-btn min-h-12" :class="onboardingPrimaryButtonClass" :disabled="!profileForm?.isValid || isSaving" data-test="onboarding-name-continue">
                <Spinner v-if="isSaving" inline class="h-4 w-4" />
                {{ t('continue') }}
                <IconArrowRight v-if="!isSaving" class="h-4 w-4" />
              </button>
            </div>
          </div>
        </form>
      </div>
    </section>
  </AppOnboardingPageFrame>
</template>

<route lang="yaml">
meta:
  layout: naked
  middleware: auth
</route>
