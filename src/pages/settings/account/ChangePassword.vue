<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import IconPassword from '~icons/heroicons/key'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { getConsoleWebOrigin } from '~/services/consoleApiHost'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { FunctionsHttpError } from '~/services/consoleClient'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { rules, validateField } from '~/utils/formValidation'
import {
  buildPasswordSetMetadata,
  isPasswordResetCaptchaError,
  needsPasswordSetup,
  PASSWORD_RULES_ATTR,
  requiresRecoveryForPasswordSetup,
  savePasswordToBrowserManager,
} from '~/utils/passwordSetup'
// tabs handled by settings layout

const isLoading = ref(false)
const isVerifying = ref(false)
const isSendingSetupLink = ref(false)
const setupLinkSent = ref(false)
const requiresSetupEmail = ref(false)
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const capgo = useConsole()
const organizationStore = useOrganizationStore()
const mainStore = useMainStore()
const mfaCode = ref('')
const captchaKey = ref(getRuntimeConfig().captchaKey)
const changeCaptcha = useConsoleTurnstileCaptcha(captchaKey)
const {
  turnstileToken,
  shouldBlockForCaptcha,
  useCaptchaFallback,
  handleCaptchaUnavailable,
  resetCaptchaWidget,
} = changeCaptcha
const { t } = useI18n()
const AUTH_MAX_PASSWORD_LENGTH = 72

function resetCaptcha() {
  resetCaptchaWidget()
}
displayStore.NavTitle = t('password')

// Check if user signed up passwordless or via GitHub OAuth (no user-chosen password yet)
const isPasswordlessAccount = computed(() => needsPasswordSetup(mainStore.auth))

// Check if user needs to verify password for current org
const needsPasswordVerification = computed(() => {
  const org = organizationStore.currentOrganization
  return org?.password_policy_config?.enabled && org?.password_has_access === false
})

// Get current org's password policy (use defaults if no policy)
const passwordPolicy = computed(() => {
  const org = organizationStore.currentOrganization
  if (org?.password_policy_config?.enabled) {
    return {
      ...org.password_policy_config,
      min_length: Math.min(org.password_policy_config.min_length, AUTH_MAX_PASSWORD_LENGTH),
    }
  }
  // Default policy
  return {
    min_length: 6,
    require_uppercase: true,
    require_number: true,
    require_special: true,
  }
})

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

// Verify password form
const verifyCurrentPassword = ref('')
const verifySubmitted = ref(false)
const verifyFormErrors = ref<string[]>([])
const verifyCurrentPasswordErrors = computed(() => validateField(verifyCurrentPassword.value, [rules.required(t('current-password'))]))

// Change password form
const currentPasswordInput = ref('')
const newPassword = ref('')
const passwordConfirm = ref('')
const changeFormErrors = ref<string[]>([])
const currentPasswordErrors = computed(() => (isPasswordlessAccount.value
  ? []
  : validateField(currentPasswordInput.value, [rules.required(t('current-password'))])))
const newPasswordErrors = computed(() => validateField(newPassword.value, passwordRules.value))
const passwordConfirmErrors = computed(() => validateField(passwordConfirm.value, [
  rules.required(t('password-confirmatio')),
  rules.confirm(t('password-confirmatio'), () => newPassword.value),
]))

// Build dynamic help text based on org's password policy
const helpText = computed(() => {
  const requirements = []
  requirements.push(`${passwordPolicy.value.min_length} ${t('characters-minimum')}`)
  if (passwordPolicy.value.require_uppercase)
    requirements.push(t('one-uppercase'))
  if (passwordPolicy.value.require_number)
    requirements.push(t('one-number'))
  if (passwordPolicy.value.require_special)
    requirements.push(t('one-special-character'))

  return requirements.join(', ')
})

// Verify existing password meets org requirements (no password change needed)
async function onVerifySubmit() {
  verifySubmitted.value = true
  if (verifyCurrentPasswordErrors.value.length)
    return
  if (isVerifying.value)
    return
  verifyFormErrors.value = []
  await verifyPassword({ current_password: verifyCurrentPassword.value })
}

async function verifyPassword(form: { current_password: string }) {
  if (isVerifying.value)
    return
  isVerifying.value = true

  try {
    const user = mainStore.user
    if (!user?.email) {
      verifyFormErrors.value = [t('user-not-found')]
      return
    }

    const orgId = organizationStore.currentOrganization?.gid
    if (!orgId) {
      verifyFormErrors.value = [t('no-organization-selected')]
      return
    }

    // Call the backend to validate password compliance
    const { data: compliancePayload, error: complianceInvokeError } = await invokeCapgoApi<{ error?: string, message?: string }>('private/validate_password_compliance', {
      body: {
        email: user.email,
        password: form.current_password,
        org_id: orgId,
        ...(turnstileToken.value ? { captcha_token: turnstileToken.value } : {}),
      },
    })

    let result: { error?: string, message?: string } = compliancePayload ?? {}
    if (complianceInvokeError instanceof FunctionsHttpError && complianceInvokeError.context instanceof Response) {
      result = await complianceInvokeError.context.json().catch(() => result) as { error?: string, message?: string }
    }

    if (complianceInvokeError) {
      if (result.error === 'captcha_failed') {
        toast.error(t('captcha-fail'))
        resetCaptcha()
      }
      else if (result.error === 'invalid_credentials') {
        verifyFormErrors.value = [t('invalid-password')]
        resetCaptcha()
      }
      else if (result.error === 'password_does_not_meet_policy') {
        verifyFormErrors.value = [t('password-does-not-meet-requirements')]
      }
      else {
        verifyFormErrors.value = [result.message || t('verification-failed')]
      }
      return
    }

    toast.success(t('password-verified-successfully'))
    resetCaptcha()

    // Refresh org data to update access status
    await organizationStore.fetchOrganizations()

    verifyCurrentPassword.value = ''
    verifySubmitted.value = false
  }
  catch (error) {
    console.error('Failed to verify password compliance', error)
    const message = t('verification-failed')
    verifyFormErrors.value = [message]
    toast.error(message)
  }
  finally {
    isVerifying.value = false
  }
}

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
        text: t('button-cancel'),
        role: 'cancel',
      },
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
  const canceled = await dialogStore.onDialogDismiss()
  return !canceled
}

async function ensureMfaIfNeeded() {
  const aal = await capgo.auth.mfa.getAuthenticatorAssuranceLevel()
  if (aal.error || !aal.data) {
    console.error('Cannot check MFA assurance level', aal.error)
    reportPasswordUpdateError(aal.error?.message || t('account-password-error'))
    return false
  }
  const { currentLevel, nextLevel } = aal.data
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

async function updatePasswordWithCurrent(password: string, currentPassword?: string) {
  const passwordSetMetadata = buildPasswordSetMetadata()
  if (isPasswordlessAccount.value && !currentPassword) {
    return capgo.auth.updateUser({
      password,
      data: passwordSetMetadata,
    })
  }
  return capgo.auth.updateUser({
    password,
    current_password: currentPassword,
    data: {
      password_set_at: passwordSetMetadata.password_set_at,
    },
  })
}

async function sendSetupEmailWithCaptchaFallback(email: string, redirectTo: string) {
  isSendingSetupLink.value = true
  setupLinkSent.value = false
  try {
    const { error } = await requestConsoleCaptchaFallbackEmail(email, 'recover', redirectTo)
    if (error) {
      reportPasswordUpdateError(t('account-password-error'))
      return
    }
    requiresSetupEmail.value = false
    setupLinkSent.value = true
    toast.success(t('passwordless-setup-link-sent'))
  }
  finally {
    isSendingSetupLink.value = false
  }
}

async function sendPasswordSetupEmail() {
  const email = mainStore.user?.email ?? mainStore.auth?.email
  if (!email || isSendingSetupLink.value)
    return
  const redirectTo = `${getConsoleWebOrigin()}/forgot_password?step=2`
  if (useCaptchaFallback()) {
    await sendSetupEmailWithCaptchaFallback(email, redirectTo)
    return
  }

  if (shouldBlockForCaptcha()) {
    requiresSetupEmail.value = true
    return
  }

  isSendingSetupLink.value = true
  setupLinkSent.value = false
  const token = turnstileToken.value
  let resetError: { code?: string, message?: string } | null = null
  try {
    const result = await capgo.auth.resetPasswordForEmail(email, {
      redirectTo,
      ...(token ? { captchaToken: token } : {}),
    })
    resetError = result.error
  }
  finally {
    if (captchaKey.value)
      resetCaptchaWidget()
    isSendingSetupLink.value = false
  }

  if (resetError) {
    reportPasswordUpdateError(
      isPasswordResetCaptchaError(resetError)
        ? t('captcha-fail')
        : (resetError.message || t('account-password-error')),
    )
    return
  }
  requiresSetupEmail.value = false
  setupLinkSent.value = true
  toast.success(t('passwordless-setup-link-sent'))
}

async function onChangeSubmit() {
  if (isLoading.value || isSendingSetupLink.value)
    return
  if (requiresSetupEmail.value) {
    changeFormErrors.value = []
    await sendPasswordSetupEmail()
    return
  }
  if (currentPasswordErrors.value.length || newPasswordErrors.value.length || passwordConfirmErrors.value.length)
    return
  changeFormErrors.value = []
  await submit({ current_password: currentPasswordInput.value, password: newPassword.value, password_confirm: passwordConfirm.value })
}

async function handlePasswordUpdateError(updateError: { code?: string, message?: string }) {
  if (isPasswordlessAccount.value && requiresRecoveryForPasswordSetup(updateError)) {
    requiresSetupEmail.value = true
    await sendPasswordSetupEmail()
    return
  }
  // Auth error codes from GoTrue user update (do not match on message text —
  // current_password_mismatch reuses the same message as current_password_required).
  if (updateError.code === 'current_password_required') {
    reportPasswordUpdateError(t('current-password-required'))
    return
  }
  if (updateError.code === 'current_password_mismatch' || updateError.code === 'invalid_credentials') {
    reportPasswordUpdateError(t('invalid-password'))
    return
  }
  reportPasswordUpdateError(updateError.message || t('account-password-error'))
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
    let { data: updatedData, error: updateError } = await updatePasswordWithCurrent(form.password, form.current_password)

    if (!isPasswordlessAccount.value && (updateError?.code === 'reauthentication_needed' || updateError?.code === 'reauthentication_not_valid')) {
      const refreshed = await refreshSessionWithCurrentPassword(form.current_password)
      if (!refreshed)
        return
      const retry = await updatePasswordWithCurrent(form.password, form.current_password)
      updatedData = retry.data
      updateError = retry.error
    }

    if (updateError) {
      await handlePasswordUpdateError(updateError)
      return
    }

    const email = mainStore.user?.email ?? mainStore.auth?.email ?? ''
    await savePasswordToBrowserManager(email, form.password)
    if (updatedData?.user)
      mainStore.auth = updatedData.user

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
  }
  catch (error) {
    console.error('Failed to change password', error)
    reportPasswordUpdateError(t('account-password-error'))
  }
  finally {
    isLoading.value = false
  }
}
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 md:pb-0 max-h-fit grow">
      <!-- Password Verification Section (shown when user needs to verify) -->
      <div v-if="needsPasswordVerification" class="px-4 py-4 space-y-6 border-b sm:px-0 md:pt-0 md:pb-6 border-slate-300 dark:border-slate-700">
        <!-- Info banner with requirements -->
        <div class="p-4 text-[#BB4D00] bg-[#FFFBEC] rounded-lg border border-orange-200">
          <h3 class="mb-3 text-lg font-semibold text-[#973C00]">
            {{ t('password-action-required') }}
          </h3>

          <!-- Password requirements list -->
          <div class="mb-4 p-3 bg-[#FFFBEC] rounded-md">
            <p class="text-sm font-medium text-[#973C00] mb-2">
              {{ t('password-must-meet') }}
            </p>
            <ul class="text-sm space-y-1">
              <li class="flex items-center gap-2">
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="currentColor">
                  <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
                </svg>
                {{ passwordPolicy.min_length }} {{ t('characters-minimum') }}
              </li>
              <li v-if="passwordPolicy.require_uppercase" class="flex items-center gap-2">
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="currentColor">
                  <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
                </svg>
                {{ t('one-uppercase') }}
              </li>
              <li v-if="passwordPolicy.require_number" class="flex items-center gap-2">
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="currentColor">
                  <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
                </svg>
                {{ t('one-number') }}
              </li>
              <li v-if="passwordPolicy.require_special" class="flex items-center gap-2">
                <svg class="w-4 h-4 shrink-0" viewBox="0 0 20 20" fill="currentColor">
                  <path fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clip-rule="evenodd" />
                </svg>
                {{ t('one-special-character') }}
              </li>
            </ul>
          </div>

          <!-- Instructions -->
          <div class="text-sm space-y-2">
            <p>
              <strong>{{ t('password-if-meets') }}</strong> {{ t('auth-verify-access-hint') }}
            </p>
            <p>
              <strong>{{ t('password-if-not-meets') }}</strong> {{ t('password-change-then-verify') }}
            </p>
          </div>
        </div>

        <form id="verify-password" novalidate @submit.prevent="onVerifySubmit">
          <section>
            <h2 class="mb-4 text-xl font-bold dark:text-white text-slate-800">
              {{ t('verify-current-password') }}
            </h2>
            <div class="space-y-4">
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
            </div>
            <ul v-if="verifyFormErrors.length" role="alert" class="mb-1.5">
              <li v-for="e in verifyFormErrors" :key="e" class="text-xs text-red-600 dark:text-red-400">
                {{ e }}
              </li>
            </ul>
          </section>
          <footer class="py-5">
            <button class="d-btn d-btn-primary min-w-20" type="submit" :disabled="isVerifying">
              <Spinner v-if="isVerifying" size="w-4 h-4" color="fill-gray-100 text-gray-200 dark:text-gray-600" />
              <span v-else>{{ t('verify-password') }}</span>
            </button>
          </footer>
        </form>
      </div>

      <!-- Change Password Section -->
      <form id="change-pass" method="post" autocomplete="on" novalidate @submit.prevent="onChangeSubmit">
        <!-- Panel body -->
        <div class="px-4 py-4 space-y-6 sm:px-0" :class="needsPasswordVerification ? 'md:pt-6' : 'md:py-0'">
          <PageHeader :title="isPasswordlessAccount ? t('passwordless-set-password-heading') : t('account-password-heading')" />
          <div
            v-if="isPasswordlessAccount"
            data-test="passwordless-set-password-notice"
            class="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200 space-y-3"
          >
            <p>{{ t('passwordless-account-notice') }}</p>
            <div class="flex flex-wrap items-center gap-3">
              <button
                type="button"
                data-test="passwordless-send-setup-link"
                class="d-btn d-btn-outline d-btn-sm"
                :disabled="isSendingSetupLink || shouldBlockForCaptcha()"
                @click="sendPasswordSetupEmail"
              >
                <Spinner v-if="isSendingSetupLink" size="w-4 h-4" />
                <span v-else>{{ t('passwordless-send-setup-link') }}</span>
              </button>
              <output v-if="setupLinkSent" class="text-xs text-emerald-600 dark:text-emerald-400">
                {{ t('passwordless-setup-link-sent') }}
              </output>
            </div>
            <p
              v-if="shouldBlockForCaptcha() && !useCaptchaFallback()"
              role="status"
              data-test="password-setup-captcha-verifying"
              class="text-xs text-slate-600 dark:text-slate-300"
            >
              {{ t('login-captcha-verifying') }}
            </p>
          </div>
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
                aria-hidden="true"
                class="sr-only"
              >
              <FormField
                v-if="!isPasswordlessAccount"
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
                :passwordrules="PASSWORD_RULES_ATTR"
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
            <button
              class="d-btn d-btn-primary min-w-20"
              type="submit"
              data-test="change-password-submit"
              :disabled="isLoading || isSendingSetupLink || (requiresSetupEmail && shouldBlockForCaptcha())"
            >
              <Spinner v-if="isLoading || isSendingSetupLink" size="w-4 h-4" color="fill-gray-100 text-gray-200 dark:text-gray-600" />
              <span v-else>{{ requiresSetupEmail ? t('passwordless-send-setup-link') : t('save') }}</span>
            </button>
          </footer>
        </div>
      </form>
    </div>

    <div v-if="captchaKey && !useCaptchaFallback()" class="mt-4">
      <VueTurnstile
        :ref="(el) => { changeCaptcha.captchaComponent.value = el as typeof changeCaptcha.captchaComponent.value }"
        v-model="turnstileToken"
        size="flexible"
        :site-key="captchaKey"
        @expired="resetCaptchaWidget()"
        @error="handleCaptchaUnavailable('Turnstile error', $event)"
        @unsupported="handleCaptchaUnavailable('Turnstile unsupported')"
      />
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
            autocomplete="one-time-code"
            autocapitalize="none"
            autocorrect="off"
            enterkeyhint="done"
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
