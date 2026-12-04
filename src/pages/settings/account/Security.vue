<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import IconWarning from '~icons/heroicons/exclamation-triangle'
import PasskeysSection from '~/components/account/PasskeysSection.vue'
import TwoFactorSection from '~/components/account/TwoFactorSection.vue'
import { orgNeedsPasswordVerification } from '~/composables/usePasswordPolicy'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'

const { t } = useI18n()
const displayStore = useDisplayStore()
const organizationStore = useOrganizationStore()
displayStore.NavTitle = t('security')

// Every org (not only the current one) whose password policy still needs the user to verify.
const orgsNeedingVerification = computed(() => organizationStore.organizations.filter(org => !org.is_invite && orgNeedsPasswordVerification(org)))

// Passkeys and 2FA each change what the other section says.
const twoFactorEnabled = ref(false)
const passkeyCount = ref(0)
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 overflow-hidden overflow-y-auto bg-white border shadow-sm md:pb-0 max-h-fit grow md:rounded-xl dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
      <div class="p-6 space-y-6">
        <h2 class="text-2xl font-bold dark:text-white text-slate-800">
          {{ t('security') }}
        </h2>

        <div v-if="orgsNeedingVerification.length" role="alert" class="flex flex-col gap-3 p-3 rounded-lg border border-orange-200 bg-[#FFFBEC] text-[#973C00] sm:flex-row sm:items-center dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-200" data-test="password-verification-banner">
          <div class="flex items-center flex-1 gap-3">
            <IconWarning class="w-5 h-5 shrink-0 text-amber-500 dark:text-amber-400" aria-hidden="true" />
            <p class="text-sm">
              {{ t('password-verification-required-description') }}
            </p>
          </div>
          <!-- One org at a time: the banner stays while another one still needs it. -->
          <RouterLink
            :to="{ path: '/settings/account/verify-password', query: { org: orgsNeedingVerification[0].gid } }"
            class="self-start d-btn d-btn-warning d-btn-sm shrink-0 sm:self-center"
            data-test="verify-password-link"
          >
            {{ t('verify-password') }}
          </RouterLink>
        </div>

        <section class="space-y-4" data-test="password-section">
          <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div class="space-y-1">
              <h3 class="text-xl font-semibold dark:text-white text-slate-800">
                {{ t('password') }}
              </h3>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('security-password-description') }}
              </p>
            </div>
            <RouterLink to="/settings/account/change-password" class="d-btn d-btn-outline d-btn-sm shrink-0" data-test="change-password">
              {{ t('change-password') }}
            </RouterLink>
          </div>
        </section>

        <div class="pt-6 border-t border-slate-200 dark:border-white/10 empty:hidden">
          <PasskeysSection :two-factor-enabled="twoFactorEnabled" @update:count="passkeyCount = $event" />
        </div>

        <div class="pt-6 border-t border-slate-200 dark:border-white/10">
          <TwoFactorSection :has-passkeys="passkeyCount > 0" @update:enabled="twoFactorEnabled = $event" />
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
path: /settings/account/security
meta:
  layout: settings
</route>
