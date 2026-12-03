<script setup lang="ts">
import type { Organization } from '~/stores/organization'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import IconPassword from '~icons/heroicons/key'
import FormField from '~/components/forms/FormField.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { usePasswordPolicy } from '~/composables/usePasswordPolicy'
import { invokeCapgoApi } from '~/services/capgoApi'
import { FunctionsHttpError } from '~/services/consoleClient'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { rules, validateField } from '~/utils/formValidation'
import { safeResetTurnstile } from '~/utils/turnstile'

// Confirms that the user's current password meets one organization's password policy.
const props = defineProps<{ org: Organization }>()
const emit = defineEmits<{ verified: [] }>()

const { t } = useI18n()
const mainStore = useMainStore()
const organizationStore = useOrganizationStore()
const { requirements, helpText } = usePasswordPolicy(() => props.org)

const captchaKey = ref(getRuntimeConfig().captchaKey)
const captchaComponent = ref<InstanceType<typeof VueTurnstile> | null>(null)
const turnstileToken = ref('')
const isVerifying = ref(false)
const verifyCurrentPassword = ref('')
const verifySubmitted = ref(false)
const verifyFormErrors = ref<string[]>([])
const verifyCurrentPasswordErrors = computed(() => validateField(verifyCurrentPassword.value, [rules.required(t('current-password'))]))

function resetCaptcha() {
  safeResetTurnstile(captchaComponent.value)
  turnstileToken.value = ''
}

async function onVerifySubmit() {
  verifySubmitted.value = true
  if (verifyCurrentPasswordErrors.value.length || isVerifying.value)
    return
  verifyFormErrors.value = []
  await verifyPassword(verifyCurrentPassword.value)
}

async function verifyPassword(currentPassword: string) {
  isVerifying.value = true
  try {
    const email = mainStore.user?.email
    if (!email) {
      verifyFormErrors.value = [t('user-not-found')]
      return
    }

    const { data: compliancePayload, error: complianceInvokeError } = await invokeCapgoApi<{ error?: string, message?: string }>('private/validate_password_compliance', {
      body: {
        email,
        password: currentPassword,
        org_id: props.org.gid,
        ...(turnstileToken.value ? { captcha_token: turnstileToken.value } : {}),
      },
    })

    let result: { error?: string, message?: string } = compliancePayload ?? {}
    if (complianceInvokeError instanceof FunctionsHttpError && complianceInvokeError.context instanceof Response)
      result = await complianceInvokeError.context.json().catch(() => result) as { error?: string, message?: string }

    if (complianceInvokeError) {
      // Each attempt signs in with the password, which spends the CAPTCHA token.
      resetCaptcha()
      if (result.error === 'captcha_failed')
        toast.error(t('captcha-fail'))
      else if (result.error === 'invalid_credentials')
        verifyFormErrors.value = [t('invalid-password')]
      else if (result.error === 'password_does_not_meet_policy')
        verifyFormErrors.value = [t('password-does-not-meet-requirements')]
      else
        verifyFormErrors.value = [result.message || t('verification-failed')]
      return
    }

    toast.success(t('password-verified-successfully'))
    resetCaptcha()
    // Refresh org data to update access status
    await organizationStore.fetchOrganizations()
    verifyCurrentPassword.value = ''
    verifySubmitted.value = false
    emit('verified')
  }
  finally {
    isVerifying.value = false
  }
}
</script>

<template>
  <div class="space-y-6" data-test="password-policy-verify">
    <div class="p-4 text-[#BB4D00] bg-[#FFFBEC] rounded-lg border border-orange-200">
      <p class="mb-3 text-sm font-medium text-[#973C00]">
        {{ t('password-verify-org-requirements', { org: org.name }) }}
      </p>
      <ul class="mb-4 text-sm space-y-1">
        <li v-for="requirement in requirements" :key="requirement" class="flex items-center gap-2">
          <svg class="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
          </svg>
          {{ requirement }}
        </li>
      </ul>
      <p class="text-sm">
        {{ t('password-verify-not-meeting') }}
        <RouterLink to="/settings/account/change-password" class="font-semibold underline" data-test="verify-change-password">
          {{ t('change-password') }}
        </RouterLink>
      </p>
    </div>

    <form id="verify-password" novalidate @submit.prevent="onVerifySubmit">
      <FormField
        v-model="verifyCurrentPassword"
        type="password"
        name="current_password"
        :prefix-icon="IconPassword"
        autocomplete="current-password"
        outer-class="sm:w-1/2"
        :label="t('current-password')"
        :help="helpText"
        :errors="verifyCurrentPasswordErrors"
        :submitted="verifySubmitted"
      />
      <ul v-if="verifyFormErrors.length" role="alert" class="mb-1.5">
        <li v-for="e in verifyFormErrors" :key="e" class="text-xs text-red-600 dark:text-red-400">
          {{ e }}
        </li>
      </ul>
      <div v-if="!!captchaKey" class="mt-4">
        <VueTurnstile ref="captchaComponent" v-model="turnstileToken" size="flexible" :site-key="captchaKey" />
      </div>
      <footer class="py-5">
        <button class="d-btn d-btn-primary min-w-20" type="submit" :disabled="isVerifying" data-test="verify-password-submit">
          <Spinner v-if="isVerifying" size="w-4 h-4" color="fill-gray-100 text-gray-200 dark:text-gray-600" />
          <span v-else>{{ t('verify-password') }}</span>
        </button>
      </footer>
    </form>
  </div>
</template>
