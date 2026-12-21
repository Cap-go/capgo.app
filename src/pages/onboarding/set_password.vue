<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { authGhostButtonClass, authPanelClass, authPrimaryButtonClass } from '~/components/auth/pageStyles'
import PasswordSetupTurnstile from '~/components/auth/PasswordSetupTurnstile.vue'
import FormField from '~/components/forms/FormField.vue'
import { usePasswordSetupRecovery } from '~/composables/usePasswordSetupRecovery'
import IconPassword from '~/icons/key.svg?component'
import { useConsole } from '~/services/console'
import { openSupport } from '~/services/support'
import { useMainStore } from '~/stores/main'
import { rules, validateField } from '~/utils/formValidation'
import {
  applyPasswordSetMetadataToUser,
  buildPasswordSetMetadata,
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
const recovery = usePasswordSetupRecovery({
  redirectPath: '/onboarding/set_password',
  captchaEnabled: needsEmail => !isRecoverySession.value || needsEmail,
  onError: (message) => {
    formErrors.value = [message]
  },
  getRequestScope: () => ({ userId: main.auth?.id ?? '', authGeneration: main.authGeneration }),
  isSameRequestScope: (a, b) => a.userId === b.userId && a.authGeneration === b.authGeneration,
})
const {
  requiresSetupEmail,
  setupLinkSent,
  isSendingSetupLink,
  shouldBlockForCaptcha,
  useCaptchaFallback,
  sendPasswordSetupEmail,
} = recovery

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

const isInitializingSession = ref(true)
const isSessionReady = ref(false)
let sessionInitSeq = 0

function applyAuthenticatedUser(user: NonNullable<typeof main.auth>) {
  main.auth = user
  sessionEmail.value = user.email ?? ''
  isSessionReady.value = true
}

async function restoreExistingSession(isCurrentInit: () => boolean): Promise<boolean> {
  const { data: sessionData } = await capgo.auth.getSession()
  if (!isCurrentInit())
    return true
  if (sessionData?.session?.user) {
    applyAuthenticatedUser(sessionData.session.user)
    return true
  }
  return false
}

async function signInUser() {
  const initSeq = ++sessionInitSeq
  isInitializingSession.value = true
  isSessionReady.value = false
  formErrors.value = []
  const isCurrentInit = () => initSeq === sessionInitSeq

  try {
    const params = getRecoveryParams()
    if (params.error) {
      isRecoverySession.value = false
      formErrors.value = [params.errorDescription || params.error]
      await restoreExistingSession(isCurrentInit)
      return
    }

    if (hasRecoveryTokens(params)) {
      isRecoverySession.value = true
      requiresSetupEmail.value = false
      setupLinkSent.value = false
      const { data: recovered, error: recoveryError } = await restoreRecoverySession(params)
      if (!isCurrentInit())
        return
      const recoveredUser = recoveryError ? null : (recovered?.user ?? recovered?.session?.user)
      if (!recoveredUser) {
        if (recoveryError)
          console.error('Failed to establish password reset session', recoveryError)
        formErrors.value = [recoveryError?.message || t('account-password-error')]
        return
      }
      applyAuthenticatedUser(recoveredUser)
      return
    }

    // Also support already-signed-in users (e.g. passwordless or GitHub OAuth signups setting a password).
    isRecoverySession.value = false
    const hasSession = await restoreExistingSession(isCurrentInit)
    if (!hasSession && isCurrentInit())
      router.push('/login')
  }
  catch (error) {
    if (!isCurrentInit())
      return
    console.error('Failed to initialize password setup session', error)
    formErrors.value = [error instanceof Error && error.message ? error.message : t('account-password-error')]
  }
  finally {
    if (isCurrentInit())
      isInitializingSession.value = false
  }
}

async function submit(form: { password: string }) {
  if (isLoading.value)
    return
  const submittedUserId = main.auth?.id ?? ''
  const submittedAuthGeneration = main.authGeneration
  const submittedEmail = userEmail.value
  isLoading.value = true
  try {
    const passwordSetMetadata = buildPasswordSetMetadata()
    const { data, error: updateError } = await capgo.auth.updateUser({
      password: form.password,
      data: passwordSetMetadata,
    })
    if (main.authGeneration !== submittedAuthGeneration || (submittedUserId && main.auth?.id !== submittedUserId))
      return
    if (updateError) {
      if (requiresRecoveryForPasswordSetup(updateError)) {
        requiresSetupEmail.value = true
        await sendPasswordSetupEmail(submittedEmail)
        return
      }
      formErrors.value = [updateError.message || t('account-password-error')]
      return
    }

    await savePasswordToBrowserManager(submittedEmail, form.password)

    if (main.authGeneration !== submittedAuthGeneration || (submittedUserId && main.auth?.id !== submittedUserId))
      return
    const { data: sessionData } = await capgo.auth.getSession()
    const currentSessionUserId = sessionData?.session?.user?.id ?? ''
    if (submittedUserId && currentSessionUserId && currentSessionUserId !== submittedUserId)
      return

    if (data?.user) {
      if (!currentSessionUserId || data.user.id === currentSessionUserId)
        main.auth = data.user
    }
    else if (main.auth && (!currentSessionUserId || main.auth.id === currentSessionUserId)) {
      main.auth = applyPasswordSetMetadataToUser(main.auth, passwordSetMetadata) ?? main.auth
    }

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

const isSubmitDisabled = computed(() =>
  isLoading.value
  || isSendingSetupLink.value
  || isInitializingSession.value
  || !isSessionReady.value
  || (requiresSetupEmail.value && shouldBlockForCaptcha()),
)

async function onSubmit() {
  if (isLoading.value || isSendingSetupLink.value || isInitializingSession.value || !isSessionReady.value)
    return
  submitted.value = true
  formErrors.value = []
  if (requiresSetupEmail.value) {
    await sendPasswordSetupEmail(userEmail.value)
    return
  }
  if (passwordErrors.value.length || passwordConfirmErrors.value.length)
    return
  return submit({ password: password.value })
}

watch(
  () => [
    route.path,
    route.hash,
    route.query?.code,
    route.query?.access_token,
    route.query?.refresh_token,
    route.query?.error,
    route.query?.error_description,
  ],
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

        <PasswordSetupTurnstile :recovery="recovery" :show="!isRecoverySession || requiresSetupEmail" />

        <output
          v-if="requiresSetupEmail && shouldBlockForCaptcha() && !useCaptchaFallback()"
          data-test="password-setup-captcha-verifying"
          class="block text-xs text-slate-600 dark:text-slate-300"
        >
          {{ t('login-captcha-verifying') }}
        </output>

        <div>
          <button
            type="submit"
            data-test="set-password-submit"
            :disabled="isSubmitDisabled"
            :aria-busy="isLoading || isSendingSetupLink || isInitializingSession ? 'true' : 'false'"
            :class="authPrimaryButtonClass"
          >
            <Spinner v-if="isLoading || isSendingSetupLink || isInitializingSession" inline class="mr-1 h-5 w-5 align-middle text-white" />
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
