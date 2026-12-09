<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import PageHeader from '~/components/PageHeader.vue'
import { useConsole } from '~/services/console'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { resolveAccountEmailPref } from '~/utils/accountEmailPreferenceDefaults'
// tabs handled by settings layout

const { t } = useI18n()
const main = useMainStore()
const capgo = useConsole()
const isLoading = ref(false)
const enableNotifications = ref(main.user?.enable_notifications ?? true)
const optForNewsletters = ref(main.user?.opt_for_newsletters ?? true)
const displayStore = useDisplayStore()
displayStore.NavTitle = t('notifications')

type EmailPreferenceKey = Parameters<typeof resolveAccountEmailPref>[1]
type EmailPreferences = Partial<Record<EmailPreferenceKey, boolean>>

const emailPrefs = computed<EmailPreferences>(() => {
  // email_preferences is a JSONB column added in migration 20251228064121
  const prefs = (main.user as any)?.email_preferences as EmailPreferences | null | undefined
  return prefs ?? {}
})

function getEmailPref(key: EmailPreferenceKey): boolean {
  return resolveAccountEmailPref(emailPrefs.value, key)
}

async function submitNotif() {
  if (!main.user?.id)
    return

  isLoading.value = true
  enableNotifications.value = !enableNotifications.value
  const { data, error } = await capgo
    .from('users')
    .update({
      enable_notifications: enableNotifications.value,
    })
    .eq('id', main.user.id)
    .select()
    .single()
  if (error || !data) {
    // The toggle flipped before the save; flip it back so it shows the saved value.
    enableNotifications.value = !enableNotifications.value
    toast.error(t('account-notification-update-failed'))
  }
  else {
    main.user = data
    toast.success(t('account-notification-updated'))
  }
  isLoading.value = false
}

async function submitDoi() {
  if (!main.user?.id)
    return

  isLoading.value = true

  optForNewsletters.value = !optForNewsletters.value
  const { data, error } = await capgo
    .from('users')
    .update({
      opt_for_newsletters: optForNewsletters.value,
    })
    .eq('id', main.user.id)
    .select()
    .single()
  if (error || !data) {
    optForNewsletters.value = !optForNewsletters.value
    toast.error(t('account-notification-update-failed'))
  }
  else {
    main.user = data
    toast.success(t('account-notification-updated'))
  }
  isLoading.value = false
}

async function toggleEmailPref(key: EmailPreferenceKey) {
  if (!main.user?.id)
    return

  isLoading.value = true
  const currentPrefs = emailPrefs.value
  const newValue = !resolveAccountEmailPref(currentPrefs, key)
  const updatedPrefs = { ...currentPrefs, [key]: newValue }
  const previousUser = main.user
  // Show the new value right away and restore the previous one if the save fails.
  main.user = { ...main.user, email_preferences: updatedPrefs } as typeof main.user

  // email_preferences is a JSONB column added in migration 20251228064121
  const { data, error } = await capgo
    .from('users')
    .update({
      email_preferences: updatedPrefs,
    } as any)
    .eq('id', previousUser.id)
    .select()
    .single()
  if (error || !data) {
    main.user = previousUser
    toast.error(t('account-notification-update-failed'))
  }
  else {
    main.user = data
    toast.success(t('account-notification-updated'))
  }
  isLoading.value = false
}
</script>

<template>
  <div>
    <div class="flex flex-col pb-8 md:pb-0 grow">
      <!-- Panel body -->
      <div class="px-4 py-4 space-y-6 sm:px-0 md:py-0">
        <PageHeader
          :title="t('my-notifications')"
          :help="t('activation-notification-desc')"
          docs-url="https://capgo.app/docs/webapp/notifications-security-advisories/"
        />

        <div class="w-full mx-auto dark:text-white">
          <!-- General Settings Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-general') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('activation-notification')" :editable="false" :value="t('activation-notification-desc')">
              <Toggle
                :disabled="isLoading"
                :value="enableNotifications"
                @change="submitNotif()"
              />
            </InfoRow>
            <InfoRow :label="t('activation-doi')" :editable="false" :value="t('activation-doi-desc')">
              <Toggle
                :disabled="isLoading"
                :value="optForNewsletters"
                @change="submitDoi()"
              />
            </InfoRow>
          </dl>

          <!-- Usage Alerts Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-usage-alerts') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('notifications-usage-limit')" :editable="false" :value="t('notifications-usage-limit-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('usage_limit')"
                @change="toggleEmailPref('usage_limit')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-credit-usage')" :editable="false" :value="t('notifications-credit-usage-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('credit_usage')"
                @change="toggleEmailPref('credit_usage')"
              />
            </InfoRow>
          </dl>

          <!-- Activity Notifications Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-activity') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('notifications-bundle-created')" :editable="false" :value="t('notifications-bundle-created-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('bundle_created')"
                @change="toggleEmailPref('bundle_created')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-bundle-deployed')" :editable="false" :value="t('notifications-bundle-deployed-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('bundle_deployed')"
                @change="toggleEmailPref('bundle_deployed')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-deploy-stats')" :editable="false" :value="t('notifications-deploy-stats-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('deploy_stats_24h')"
                @change="toggleEmailPref('deploy_stats_24h')"
              />
            </InfoRow>
          </dl>

          <!-- Statistics Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-statistics') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('notifications-weekly-stats')" :editable="false" :value="t('notifications-weekly-stats-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('weekly_stats')"
                @change="toggleEmailPref('weekly_stats')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-monthly-stats')" :editable="false" :value="t('notifications-monthly-stats-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('monthly_stats')"
                @change="toggleEmailPref('monthly_stats')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-billing-period-stats')" :editable="false" :value="t('notifications-billing-period-stats-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('billing_period_stats')"
                @change="toggleEmailPref('billing_period_stats')"
              />
            </InfoRow>
          </dl>

          <!-- Issues & Errors Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-issues') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('notifications-device-error')" :editable="false" :value="t('notifications-device-error-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('device_error')"
                @change="toggleEmailPref('device_error')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-channel-self-rejected')" :editable="false" :value="t('notifications-channel-self-rejected-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('channel_self_rejected')"
                @change="toggleEmailPref('channel_self_rejected')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-bundle-incompatible')" :editable="false" :value="t('notifications-bundle-incompatible-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('bundle_incompatible')"
                @change="toggleEmailPref('bundle_incompatible')"
              />
            </InfoRow>
          </dl>

          <!-- Realtime CLI Feed Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-realtime') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('notifications-cli-realtime-feed')" :editable="false" :value="t('notifications-cli-realtime-feed-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('cli_realtime_feed')"
                @change="toggleEmailPref('cli_realtime_feed')"
              />
            </InfoRow>
          </dl>

          <!-- Security advisories -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-security-advisories') }}
          </h3>
          <dl id="security-updates-email" class="divide-y divide-slate-200 dark:divide-slate-500 mb-8">
            <InfoRow :label="t('notifications-security-updates')" :editable="false" :value="t('notifications-security-updates-desc')" data-testid="security-updates-email-toggle">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('security_updates')"
                @change="toggleEmailPref('security_updates')"
              />
            </InfoRow>
          </dl>

          <!-- Onboarding Section -->
          <h3 class="text-lg font-semibold mb-4 dark:text-white text-slate-700">
            {{ t('notifications-onboarding') }}
          </h3>
          <dl class="divide-y divide-slate-200 dark:divide-slate-500">
            <InfoRow :label="t('notifications-onboarding-emails')" :editable="false" :value="t('notifications-onboarding-emails-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('onboarding')"
                @change="toggleEmailPref('onboarding')"
              />
            </InfoRow>
            <InfoRow :label="t('notifications-builder-onboarding')" :editable="false" :value="t('notifications-builder-onboarding-desc')">
              <Toggle
                :disabled="isLoading"
                :value="getEmailPref('builder_onboarding')"
                @change="toggleEmailPref('builder_onboarding')"
              />
            </InfoRow>
          </dl>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
</route>
