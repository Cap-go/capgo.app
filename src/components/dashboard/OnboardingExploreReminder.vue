<script setup lang="ts">
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { isAuthFlowPath } from '~/utils/authFlowRoutes'
import {
  dismissOnboardingExplorationReminder,
  markOnboardingExplorationReminderShown,
  shouldShowOnboardingExplorationReminder,
} from '~/utils/onboardingRedirect'

const props = defineProps<{ appId: string }>()
const main = useMainStore()
const dialogStore = useDialogV2Store()
const router = useRouter()
const route = useRoute()
const { t } = useI18n()

watch([() => props.appId, () => main.user?.id ?? main.auth?.id, () => dialogStore.showDialog, () => route.path], ([appId, userId, dialogOpen, path]) => {
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  // Never on top of a sign-in or authorization page (CLI login, MCP connect).
  if (!userId || !appId || dialogOpen || isAuthFlowPath(path) || !shouldShowOnboardingExplorationReminder({ appId, userId, navigationType: navigation?.type }))
    return

  markOnboardingExplorationReminderShown()
  dialogStore.openDialog({
    id: 'onboarding-exploration-reminder',
    size: '2xl',
    title: t('app-onboarding-exploration-reminder-title'),
    description: t('app-onboarding-exploration-reminder-description'),
    buttons: [
      { text: t('app-onboarding-exploration-reminder-continue'), role: 'secondary' },
      {
        text: t('app-onboarding-exploration-reminder-setup'),
        role: 'primary',
        handler: () => { void router.push({ path: '/onboarding/app', query: { resume: appId, step: 'setup' } }) },
      },
      { text: t('app-onboarding-dont-show-again'), role: 'cancel', placement: 'start', handler: () => dismissOnboardingExplorationReminder(userId) },
    ],
  })
}, { immediate: true, flush: 'post' })
</script>

<template>
  <span hidden />
</template>
