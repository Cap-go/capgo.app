<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import IconPassword from '~icons/heroicons/key'
import FormField from '~/components/forms/FormField.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { orgNeedsPasswordVerification, usePasswordPolicy } from '~/composables/usePasswordPolicy'
import { useConsole } from '~/services/console'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { rules, validateField } from '~/utils/formValidation'
import { safeResetTurnstile } from '~/utils/turnstile'
// tabs handled by settings layout

const isLoading = ref(false)
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const capgo = useConsole()
const organizationStore = useOrganizationStore()
const mainStore = useMainStore()
const mfaCode = ref('')
const turnstileToken = ref('')
const captchaKey = ref(getRuntimeConfig().captchaKey)
const captchaComponent = ref<InstanceType<typeof VueTurnstile> | null>(null)
const { t } = useI18n()
const router = useRouter()
const { passwordPolicy, helpText } = usePasswordPolicy()

function resetCaptcha() {
  safeResetTurnstile(captchaComponent.value)
  turnstileToken.value = ''
}
displayStore.NavTitle = t('password')

// Build dynamic validation rules based on org's password policy
const passwordRules = computed(() => {
  const label = t('password')
  const fieldRules = [rules.required(label), rules.length(label, passwordPolicy.value.min_length)]

  if (passwordPolicy.value.require_uppercase) {
    fieldRules.push(rules.containsUppercase(label))
  }
  // containsAlpha ensures at least one letter
  fieldRules.push(rules.containsAlpha(label))
  if (passwordPolicy.value.require_special) {
    fieldRules.push(rules.containsSymbol(label))
  }
  // Note: no number rule here; the backend regex validation enforces it

  return fieldRules
})

// Change password form
const currentPasswordInput = ref('')
const newPassword = ref('')
const passwordConfirm = ref('')
const changeFormErrors = ref<string[]>([])
const currentPasswordErrors = computed(() => validateField(currentPasswordInput.value, [rules.required(t('current-password'))]))
const newPasswordErrors = computed(() => validateField(newPassword.value, passwordRules.value))
const passwordConfirmErrors = computed(() => validateField(passwordConfirm.value, [
  rules.required(t('password-confirmatio')),
  rules.confirm(t('password-confirmatio'), () => newPassword.value),
]))

async function runMfaChallenge() {
  const { data: mfaFactors, error: mfaError } = await capgo.auth.mfa.listFactors()
  if (mfaError) {
    changeFormErrors.value = [mfaError.message]
    toast.error(mfaError.message)
    console.error('Cannot get MFA factors', mfaError)
    return false
  }
  const factor = mfaFactors.all.find(factor => factor.status === 'verified')
  if (!factor) {
    changeFormErrors.value = [t('alert-2fa-required')]
    toast.error(t('alert-2fa-required'))
    console.error('Cannot find MFA factors', mfaError)
    return false
  }

  const { data: challenge, error: errorChallenge } = await capgo.auth.mfa.challenge({ factorId: factor.id })
  if (errorChallenge) {
    changeFormErrors.value = [errorChallenge.message]
    toast.error(errorChallenge.message)
    console.error('Cannot challenge MFA factor', errorChallenge)
    return false
  }

  mfaCode.value = ''
  dialogStore.openDialog({
    title: t('alert-2fa-required'),
    description: t('alert-2fa-required-message'),
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-confirm'),
        role: 'primary',
        handler: async () => {
          const { data: _verify, error: errorVerify } = await capgo.auth.mfa.verify({
            factorId: factor.id,
            challengeId: challenge.id,
            code: mfaCode.value.replaceAll(' ', ''),
          })
          if (errorVerify) {
            toast.error(t('invalid-mfa-code'))
            return false // Prevent dialog from closing
          }
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
  return true
}

async function ensureMfaIfNeeded() {
  const aal = await capgo.auth.mfa.getAuthenticatorAssuranceLevel()
  const { currentLevel, nextLevel } = aal.data!
  if (nextLevel !== currentLevel)
    return await runMfaChallenge()
  return true
}

// Refresh the session with the current password when GoTrue requires recent reauthentication.
async function refreshSessionWithCurrentPassword(currentPassword: string) {
  const user = mainStore.user
  if (!user?.email) {
    reportPasswordUpdateError(t('account-password-error'))
    return false
  }

  const { error: signInError } = await capgo.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
    options: turnstileToken.value
      ? { captchaToken: turnstileToken.value }
      : undefined,
  })

  if (signInError?.code === 'mfa_required')
    return await runMfaChallenge()

  if (signInError) {
    resetCaptcha()
    if (signInError.message.includes('captcha'))
      toast.error(t('captcha-fail'))
    else
      reportPasswordUpdateError(t('invalid-password'))
    return false
  }

  return true
}

function reportPasswordUpdateError(message: string) {
  changeFormErrors.value = [message]
  toast.error(message)
}

async function updatePasswordWithCurrent(password: string, currentPassword: string) {
  return capgo.auth.updateUser({
    password,
    current_password: currentPassword,
  })
}

async function onChangeSubmit() {
  if (currentPasswordErrors.value.length || newPasswordErrors.value.length || passwordConfirmErrors.value.length)
    return
  if (isLoading.value)
    return
  changeFormErrors.value = []
  await submit({ current_password: currentPasswordInput.value, password: newPassword.value, password_confirm: passwordConfirm.value })
}

async function submit(form: { current_password: string, password: string, password_confirm: string }) {
  if (isLoading.value)
    return
  isLoading.value = true

  try {
    const mfaOk = await ensureMfaIfNeeded()
    if (!mfaOk)
      return

    // Auth may require current_password and/or a fresh session (reauthentication).
    let { error: updateError } = await updatePasswordWithCurrent(form.password, form.current_password)

    if (updateError?.code === 'reauthentication_needed' || updateError?.code === 'reauthentication_not_valid') {
      const refreshed = await refreshSessionWithCurrentPassword(form.current_password)
      if (!refreshed)
        return
      const retry = await updatePasswordWithCurrent(form.password, form.current_password)
      updateError = retry.error
    }

    if (updateError) {
      // Auth error codes from GoTrue user update (do not match on message text —
      // current_password_mismatch reuses the same message as current_password_required).
      if (updateError.code === 'current_password_required') {
        reportPasswordUpdateError(t('current-password-required'))
        return
      }
      if (
        updateError.code === 'current_password_mismatch'
        || updateError.code === 'invalid_credentials'
      ) {
        reportPasswordUpdateError(t('invalid-password'))
        return
      }
      reportPasswordUpdateError(updateError.message || t('account-password-error'))
      return
    }

    resetCaptcha()

    if (!organizationStore.currentOrganization?.password_has_access) {
      await organizationStore.fetchOrganizations()
    }

    // Best-effort: password already changed; do not treat other-session sign-out as failure.
    const { error: signOutError } = await capgo.auth.signOut({ scope: 'others' })
    if (signOutError)
      console.error('Failed to sign out other sessions after password change', signOutError)

    toast.success(t('changed-password-suc'))
    newPassword.value = ''
    passwordConfirm.value = ''
    currentPasswordInput.value = ''
    // An org policy may still ask to verify the new password: that happens on the Security page.
    if (organizationStore.organizations.some(org => !org.is_invite && orgNeedsPasswordVerification(org)))
      await router.push('/settings/account/security')
  }
  finally {
    isLoading.value = false
  }
}
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 overflow-hidden overflow-y-auto bg-white border shadow-sm md:pb-0 max-h-fit grow md:rounded-xl dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
      <!-- Change Password Section -->
      <form id="change-pass" novalidate @submit.prevent="onChangeSubmit">
        <!-- Panel body -->
        <div class="p-6 space-y-6">
          <h2 class="mb-5 text-2xl font-bold dark:text-white text-slate-800">
            {{ t('account-password-heading') }}
          </h2>
          <!-- Personal Info -->
          <section>
            <div class="mt-5 flex flex-col gap-4 sm:flex-row sm:flex-wrap">
              <label for="change-password-username" class="sr-only">{{ t('email') }}</label>
              <input
                id="change-password-username"
                type="email"
                name="username"
                autocomplete="username"
                :value="mainStore.user?.email ?? mainStore.auth?.email ?? ''"
                readonly
                tabindex="-1"
                class="sr-only"
              >
              <FormField
                v-model="currentPasswordInput"
                type="password"
                name="current_password"
                :prefix-icon="IconPassword"
                autocomplete="current-password"
                outer-class="sm:w-full"
                :label="t('current-password')"
                :errors="currentPasswordErrors"
                validation-visibility="live"
              />
              <FormField
                v-model="newPassword"
                type="password"
                name="password"
                :prefix-icon="IconPassword"
                autocomplete="new-password"
                outer-class="sm:w-1/2"
                :label="t('password')"
                :help="helpText"
                :errors="newPasswordErrors"
                validation-visibility="live"
              />
              <FormField
                v-model="passwordConfirm"
                type="password"
                name="password_confirm"
                :prefix-icon="IconPassword"
                autocomplete="new-password"
                outer-class="sm:w-1/2"
                :label="t('confirm-password')"
                :errors="passwordConfirmErrors"
                validation-visibility="live"
              />
            </div>
            <ul v-if="changeFormErrors.length" role="alert" class="mb-1.5">
              <li v-for="e in changeFormErrors" :key="e" class="text-xs text-red-600 dark:text-red-400">
                {{ e }}
              </li>
            </ul>
          </section>
          <!-- Panel footer -->
          <footer>
            <button class="d-btn d-btn-primary min-w-20" type="submit" :disabled="isLoading">
              <Spinner v-if="isLoading" size="w-4 h-4" color="fill-gray-100 text-gray-200 dark:text-gray-600" />
              <span v-else>{{ t('save') }}</span>
            </button>
          </footer>
        </div>
      </form>
    </div>

    <div v-if="!!captchaKey" class="mt-4">
      <VueTurnstile ref="captchaComponent" v-model="turnstileToken" size="flexible" :site-key="captchaKey" />
    </div>

    <!-- Teleport Content for 2FA Input -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('alert-2fa-required')" defer to="#dialog-v2-content">
      <div class="space-y-4">
        <div>
          <label for="mfa-code" class="block mb-2 text-sm font-medium">{{ t('enter-2fa-code') }}</label>
          <input
            id="mfa-code"
            v-model="mfaCode"
            type="text"
            placeholder="123456"
            :aria-label="t('enter-2fa-code')"
            class="w-full d-input"
            maxlength="6"
            inputmode="numeric"
          >
          <div class="text-sm text-gray-500">
            {{ t('enter-the-6-digit-code-from-your-authenticator-app') }}
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<route lang="yaml">
path: /settings/account/change-password
meta:
  layout: settings
</route>
