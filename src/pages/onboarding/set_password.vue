<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import IconPassword from '~icons/ph/key'
import { authGhostButtonClass, authPanelClass, authPrimaryButtonClass } from '~/components/auth/pageStyles'
import FormField from '~/components/forms/FormField.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { useConsole } from '~/services/console'
import { getConsoleWebOrigin } from '~/services/consoleApiHost'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { openSupport } from '~/services/support'
import { useMainStore } from '~/stores/main'
import { rules, validateField } from '~/utils/formValidation'
import {
  applyPasswordSetMetadataToUser,
  buildPasswordSetMetadata,
  isPasswordResetCaptchaError,
  PASSWORD_RULES_ATTR,
  requiresRecoveryForPasswordSetup,
  savePasswordToBrowserManager,
} from '~/utils/passwordSetup'

const isLoading = ref(false)
const capgo = useConsole()
const main = useMainStore()

const { t } = useI18n()

const router = useRouter()
const route = useRoute('/onboarding/set_password')

const password = ref('')
const passwordConfirm = ref('')
const sessionEmail = ref('')
const submitted = ref(false)
const formErrors = ref<string[]>([])
const requiresSetupEmail = ref(false)
const setupLinkSent = ref(false)
const userEmail = computed(() => sessionEmail.value || main.user?.email || main.auth?.email || '')
// The previous `contain_*` rule names were never recognized by the validator, so only length is enforced.
const passwordErrors = computed(() => validateField(password.value, [rules.required(t('password')), rules.length(t('password'), 6)]))
const passwordConfirmErrors = computed(() => validateField(passwordConfirm.value, [
  rules.required(t('password-confirmatio')),
  rules.confirm(t('password-confirmatio'), () => password.value),
]))

function firstQueryValue(value: unknown): string {
  if (typeof value === 'string')
    return value
  if (Array.isArray(value) && typeof value[0] === 'string')
    return value[0]
  return ''
}

function getRecoveryParams() {
  const hashParams = new URLSearchParams((route.hash || '').replace(/^#/, ''))
  const searchParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
  const query = (route.query ?? {}) as Record<string, unknown>
  return {
    accessToken: hashParams.get('access_token') || firstQueryValue(query.access_token) || searchParams.get('access_token') || '',
    refreshToken: hashParams.get('refresh_token') || firstQueryValue(query.refresh_token) || searchParams.get('refresh_token') || '',
    code: firstQueryValue(query.code) || searchParams.get('code') || hashParams.get('code') || '',
    error: firstQueryValue(query.error) || searchParams.get('error') || hashParams.get('error') || '',
    errorDescription: firstQueryValue(query.error_description) || searchParams.get('error_description') || hashParams.get('error_description') || '',
  }
}

function hasRecoveryTokens(params: ReturnType<typeof getRecoveryParams>) {
  return Boolean((params.accessToken && params.refreshToken) || params.refreshToken || params.code)
}

const isRecoverySession = ref(hasRecoveryTokens(getRecoveryParams()))
const captchaKey = ref(getRuntimeConfig().captchaKey)
const setupCaptcha = useConsoleTurnstileCaptcha(captchaKey, {
  enabled: () => !isRecoverySession.value || requiresSetupEmail.value,
})
const {
  turnstileToken,
  shouldBlockForCaptcha,
  useCaptchaFallback,
  handleCaptchaUnavailable,
  resetCaptchaWidget,
} = setupCaptcha

function formatResetEmailError(resetError: { code?: string, message?: string }) {
  if (isPasswordResetCaptchaError(resetError))
    return t('captcha-fail')
  return resetError.message || t('account-password-error')
}

async function restoreRecoverySession(params: ReturnType<typeof getRecoveryParams>) {
  if (params.accessToken && params.refreshToken) {
    return capgo.auth.setSession({
      access_token: params.accessToken,
      refresh_token: params.refreshToken,
    })
  }
  if (params.refreshToken) {
    return capgo.auth.refreshSession({
      refresh_token: params.refreshToken,
    })
  }
  return capgo.auth.exchangeCodeForSession(params.code)
}

async function signInUser() {
  const params = getRecoveryParams()
  if (params.error) {
    isRecoverySession.value = false
    formErrors.value = [params.errorDescription || params.error]
    const { data: sessionData } = await capgo.auth.getSession()
    if (sessionData?.session?.user) {
      main.auth = sessionData.session.user
      sessionEmail.value = sessionData.session.user.email ?? ''
    }
    return
  }

  if (hasRecoveryTokens(params)) {
    isRecoverySession.value = true
    requiresSetupEmail.value = false
    setupLinkSent.value = false
    const { data: recovered, error: recoveryError } = await restoreRecoverySession(params)
    if (recoveryError) {
      console.error('Failed to establish password reset session', recoveryError)
      formErrors.value = [recoveryError.message || t('account-password-error')]
      return
    }
    if (recovered?.user) {
      main.auth = recovered.user
      sessionEmail.value = recovered.user.email ?? ''
    }
    return
  }

  // Also support already-signed-in users (e.g. passwordless or GitHub OAuth signups setting a password).
  isRecoverySession.value = false
  const { data: sessionData } = await capgo.auth.getSession()
  if (sessionData?.session?.user) {
    main.auth = sessionData.session.user
    sessionEmail.value = sessionData.session.user.email ?? ''
    return
  }

  router.push('/login')
}

async function sendPasswordSetupEmail(email: string) {
  if (!email) {
    formErrors.value = [t('account-password-error')]
    return
  }
  const redirectTo = `${getConsoleWebOrigin()}/onboarding/set_password`
  setupLinkSent.value = false
  if (useCaptchaFallback()) {
    const { error: fallbackError } = await requestConsoleCaptchaFallbackEmail(email, 'recover', redirectTo)
    if (fallbackError) {
      formErrors.value = [t('account-password-error')]
      return
    }
    setupLinkSent.value = true
    toast.success(t('passwordless-setup-link-sent'))
    return
  }

  if (shouldBlockForCaptcha())
    return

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
  }

  if (resetError) {
    formErrors.value = [formatResetEmailError(resetError)]
    return
  }

  setupLinkSent.value = true
  toast.success(t('passwordless-setup-link-sent'))
}

async function submit(form: { password: string }) {
  if (isLoading.value)
    return
  isLoading.value = true
  try {
    const passwordSetMetadata = buildPasswordSetMetadata()
    const { data, error: updateError } = await capgo.auth.updateUser({
      password: form.password,
      data: passwordSetMetadata,
    })
    if (updateError) {
      if (requiresRecoveryForPasswordSetup(updateError)) {
        requiresSetupEmail.value = true
        await sendPasswordSetupEmail(userEmail.value)
        return
      }
      formErrors.value = [updateError.message || t('account-password-error')]
      return
    }

    await savePasswordToBrowserManager(userEmail.value, form.password)

    if (data?.user)
      main.auth = data.user
    else if (main.auth)
      main.auth = applyPasswordSetMetadataToUser(main.auth, passwordSetMetadata) ?? main.auth

    // Best-effort: password already changed; do not block the redirect if revoking other sessions fails.
    const { error: signOutError } = await capgo.auth.signOut({ scope: 'others' })
    if (signOutError)
      console.error('Failed to sign out other sessions after setting password', signOutError)

    toast.success(t('changed-password-suc'))
    await router.replace('/dashboard')
  }
  catch (error) {
    console.error('Failed to set password', error)
    formErrors.value = [error instanceof Error && error.message ? error.message : t('account-password-error')]
  }
  finally {
    isLoading.value = false
  }
}

async function onSubmit() {
  if (isLoading.value)
    return
  submitted.value = true
  formErrors.value = []
  if (requiresSetupEmail.value) {
    isLoading.value = true
    try {
      await sendPasswordSetupEmail(userEmail.value)
    }
    catch (error) {
      console.error('Failed to send password setup email', error)
      formErrors.value = [t('account-password-error')]
    }
    finally {
      isLoading.value = false
    }
    return
  }
  if (passwordErrors.value.length || passwordConfirmErrors.value.length)
    return
  return submit({ password: password.value })
}

watch(
  () => [route.path, route.hash, route.query?.code, route.query?.error],
  async () => {
    if (route && route.path === '/onboarding/set_password')
      await signInUser()
  },
  { immediate: true },
)
</script>

<template>
  <AuthPageShell
    card-width-class="max-w-md"
    :card-kicker="t('password-heading')"
    :card-title="t('password-heading')"
    :card-description="t('enter-your-new-passw')"
  >
    <form id="set-password" method="post" autocomplete="on" novalidate @submit.prevent="onSubmit">
      <div class="space-y-5 text-slate-500 dark:text-slate-300">
        <label for="set-password-username" class="sr-only">{{ t('email') }}</label>
        <input
          id="set-password-username"
          type="email"
          name="username"
          autocomplete="username"
          :value="userEmail"
          readonly
          class="sr-only"
          tabindex="-1"
          aria-hidden="true"
        >
        <ul v-if="formErrors.length" role="alert" class="mb-1.5">
          <li v-for="error in formErrors" :key="error" class="text-xs text-red-600 dark:text-red-400">
            {{ error }}
          </li>
        </ul>
        <FormField
          v-model="password"
          type="password"
          name="password"
          :prefix-icon="IconPassword"
          autocomplete="new-password"
          :passwordrules="PASSWORD_RULES_ATTR"
          enterkeyhint="send"
          :disabled="isLoading"
          :label="t('password')"
          :help="t('6-characters-minimum')"
          :errors="passwordErrors"
          validation-visibility="dirty"
          :submitted="submitted"
        />

        <FormField
          v-model="passwordConfirm"
          type="password"
          name="password_confirm"
          :prefix-icon="IconPassword"
          autocomplete="new-password"
          :disabled="isLoading"
          :label="t('confirm-password')"
          :help="t('confirm-password')"
          :errors="passwordConfirmErrors"
          validation-visibility="dirty"
          :submitted="submitted"
        />

        <output
          v-if="setupLinkSent"
          data-test="password-setup-link-sent"
          class="block rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
        >
          {{ t('passwordless-setup-link-sent') }}
        </output>

        <div v-if="captchaKey && !useCaptchaFallback() && (!isRecoverySession || requiresSetupEmail)" class="overflow-hidden">
          <VueTurnstile
            :ref="(el) => { setupCaptcha.captchaComponent.value = el as typeof setupCaptcha.captchaComponent.value }"
            v-model="turnstileToken"
            size="flexible"
            :site-key="captchaKey"
            @expired="resetCaptchaWidget()"
            @error="handleCaptchaUnavailable('Turnstile error', $event)"
            @unsupported="handleCaptchaUnavailable('Turnstile unsupported')"
          />
        </div>

        <p
          v-if="requiresSetupEmail && shouldBlockForCaptcha() && !useCaptchaFallback()"
          role="status"
          data-test="password-setup-captcha-verifying"
          class="text-xs text-slate-600 dark:text-slate-300"
        >
          {{ t('login-captcha-verifying') }}
        </p>

        <div>
          <button
            type="submit"
            data-test="set-password-submit"
            :disabled="isLoading || (requiresSetupEmail && shouldBlockForCaptcha())"
            :aria-busy="isLoading ? 'true' : 'false'"
            :class="authPrimaryButtonClass"
          >
            <svg v-if="isLoading" class="inline-block mr-1 h-5 w-5 animate-spin align-middle text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle
                class="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                stroke-width="4"
              />
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
            {{ requiresSetupEmail ? t('passwordless-send-setup-link') : t('change-password') }}
          </button>
        </div>

        <div :class="authPanelClass">
          <router-link to="/login" class="text-sm font-semibold text-[rgb(255,114,17)] transition-colors duration-200 hover:text-[rgb(235,94,0)]">
            {{ t('back-to-login-page') }}
          </router-link>
        </div>
      </div>
    </form>

    <template #footer>
      <section class="mt-6 flex flex-col items-center">
        <div class="mx-auto">
          <LangSelector />
        </div>
        <button type="button" class="mt-3" :class="authGhostButtonClass" @click="openSupport">
          {{ t('support') }}
        </button>
      </section>
    </template>
  </AuthPageShell>
</template>

<route lang="yaml">
meta:
  layout: naked
</route>
