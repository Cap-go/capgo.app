<script setup lang="ts">
import type { OnboardingPersistOptions } from '~/utils/onboardingProgressPersistence'
import type { UserOnboardingStatus } from '~/utils/userOnboardingProgress'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import Banner from '~/components/Banner.vue'
import AppOnboardingFlow from '~/components/dashboard/AppOnboardingFlow.vue'
import AppOnboardingPageFrame from '~/components/dashboard/AppOnboardingPageFrame.vue'
import OnboardingMobilePathChoice from '~/components/dashboard/OnboardingMobilePathChoice.vue'
import OnboardingSetupModeChoice from '~/components/dashboard/OnboardingSetupModeChoice.vue'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { shouldShowMobileOnboardingPath } from '~/utils/mobileOnboarding'
import { clearOnboardingAppDraft } from '~/utils/onboardingAppDraft'
import { isCurrentBrowserPhone } from '~/utils/onboardingProfile'
import { hasOnboardingConflictResumeQuery } from '~/utils/onboardingRedirect'
import { initialOnboardingSetupScreen } from '~/utils/onboardingSetupMode'
import { isPostAppOnboardingStep, parseUserOnboardingProgress, resumableOnboardingFlowStep } from '~/utils/userOnboardingProgress'

const router = useRouter()
const route = useRoute('/onboarding/app')
const { t } = useI18n()
const displayStore = useDisplayStore()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const onboardingFlow = ref<{
  persistOnboardingProgress?: (status?: UserOnboardingStatus, options?: OnboardingPersistOptions) => Promise<unknown>
} | null>(null)
const isReady = ref(false)
const isLoggingOut = ref(false)
// Existing users reach this page from "Create new organization".
const isNewOrganization = computed(() => route.query.new_org === '1')
const hasSelectableOrganization = computed(() => (
  organizationStore.hasOrganizations === true
  || (Array.isArray(organizationStore.organizations) && organizationStore.organizations.some(org => !isPendingOrganizationInvite(org)))
))
// Users pick AI or manual setup before the wizard, also when creating another organization.
// A first-time user already inside the manual wizard (saved progress, resume link) keeps it.
const savedOnboarding = parseUserOnboardingProgress(main.user?.onboarding)
const savedOnboardingRequiresConflictFlow = !isNewOrganization.value
  && savedOnboarding?.status === 'in_progress'
  && (
    savedOnboarding.flow === 'existing_org'
    || (
      savedOnboarding.flow === 'pre_org'
      && Boolean(savedOnboarding.app_id)
      && isPostAppOnboardingStep(resumableOnboardingFlowStep(savedOnboarding, 'pre_org'))
    )
  )
const explicitResume = typeof route.query.resume === 'string'
  || typeof route.query.step === 'string'
  || (isNewOrganization.value && route.query.mode === 'manual')
  || hasOnboardingConflictResumeQuery(route.query)
  || savedOnboardingRequiresConflictFlow
const setupScreen = ref(initialOnboardingSetupScreen({
  onboarding: main.user?.onboarding,
  newOrganization: isNewOrganization.value,
  resuming: explicitResume,
}))
// First-time users on a phone pick between finishing on a computer and the phone-only path.
// Users who already started the phone AI-builder path resume it across tab reloads, while
// users who opted to continue with the standard flow on their phone stay out of the chooser.
const showMobilePath = ref(shouldShowMobileOnboardingPath({
  onboarding: main.user?.onboarding,
  explicitResume,
  isNewOrganization: isNewOrganization.value,
  setupScreen: setupScreen.value,
  isPhone: isCurrentBrowserPhone(),
}))

watch(isNewOrganization, (creatingNewOrg) => {
  if (creatingNewOrg) {
    showMobilePath.value = false
    setupScreen.value = route.query.mode === 'manual' ? 'manual' : 'choice'
  }
})

async function logoutFromOnboarding() {
  if (isLoggingOut.value)
    return

  isLoggingOut.value = true
  try {
    await onboardingFlow.value?.persistOnboardingProgress?.('in_progress', { onlyIfUnsaved: true })
    clearOnboardingAppDraft(main.user?.id ?? main.auth?.id)
    await main.logout()
    await router.replace('/login')
  }
  catch (error) {
    console.error('Failed to log out from app onboarding', error)
    toast.error(t('cannot-sign-off'))
  }
  finally {
    isLoggingOut.value = false
  }
}

onMounted(async () => {
  if (!main.auth) {
    await router.replace('/login?to=/onboarding/app')
    return
  }

  displayStore.NavTitle = t('app-onboarding-badge')
  displayStore.defaultBack = '/login'
  isReady.value = true
})
</script>

<template>
  <AppOnboardingPageFrame :can-cancel="isNewOrganization && hasSelectableOrganization" :is-logging-out="isLoggingOut" @cancel="router.push('/dashboard')" @logout="logoutFromOnboarding">
    <template #actions>
      <!-- Keep trial status visible on wide screens without overlapping the title. -->
      <div class="hidden xl:flex">
        <Banner desktop />
      </div>
    </template>
    <PageLoader v-if="!isReady" class="min-h-0 flex-1" />
    <OnboardingMobilePathChoice v-else-if="showMobilePath" class="min-h-0 flex-1" @continue-here="showMobilePath = false" />
    <OnboardingSetupModeChoice
      v-else-if="setupScreen !== 'manual'"
      class="min-h-0 flex-1"
      :initial-screen="setupScreen"
      :new-organization="isNewOrganization"
      @manual="setupScreen = 'manual'"
    />
    <div v-else class="min-h-0 flex-1">
      <AppOnboardingFlow :key="isNewOrganization ? 'new-org' : 'onboarding'" ref="onboardingFlow" pre-org onboarding :new-organization="isNewOrganization" />
    </div>
  </AppOnboardingPageFrame>
</template>

<route lang="yaml">
meta:
  layout: naked
  middleware: auth
</route>
