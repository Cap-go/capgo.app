<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import PasswordPolicyVerify from '~/components/account/PasswordPolicyVerify.vue'
import { orgNeedsPasswordVerification } from '~/composables/usePasswordPolicy'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const displayStore = useDisplayStore()
const organizationStore = useOrganizationStore()
displayStore.NavTitle = t('verify-password')

// The org to verify against comes from the Security page (?org=<id>).
const org = computed(() => {
  const orgId = typeof route.query.org === 'string' ? route.query.org : ''
  const found = organizationStore.organizations.find(item => item.gid === orgId)
  return orgNeedsPasswordVerification(found) ? found : undefined
})

function backToSecurity() {
  return router.push('/settings/account/security')
}
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 overflow-hidden overflow-y-auto bg-white border shadow-sm md:pb-0 max-h-fit grow md:rounded-xl dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
      <div class="p-6 space-y-6">
        <div class="space-y-1">
          <h2 class="text-2xl font-bold dark:text-white text-slate-800">
            {{ t('verify-password') }}
          </h2>
          <p v-if="org" class="text-sm text-slate-500 dark:text-slate-400">
            {{ t('password-verify-description', { org: org.name }) }}
          </p>
        </div>

        <PasswordPolicyVerify v-if="org" :org="org" @verified="backToSecurity" />
        <div v-else class="space-y-4" data-test="password-verify-not-needed">
          <p class="text-sm text-slate-500 dark:text-slate-400">
            {{ t('password-verify-not-needed') }}
          </p>
          <RouterLink to="/settings/account/security" class="d-btn d-btn-outline d-btn-sm">
            {{ t('security') }}
          </RouterLink>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
path: /settings/account/verify-password
meta:
  layout: settings
</route>
