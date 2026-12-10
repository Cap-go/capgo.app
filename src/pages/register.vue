<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import IconEmail from '~icons/oui/email'
import IconPassword from '~icons/ph/key'
import { authGhostButtonClass, authInlineLinkClass, authPanelClass, authPrimaryButtonClass, authSecondaryButtonClass } from '~/components/auth/pageStyles'
import FormField from '~/components/forms/FormField.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { getCapgoApiErrorCode } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { FunctionsHttpError } from '~/services/consoleClient'
import { registerAccount } from '~/services/registration'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { openSupport } from '~/services/support'
import { rules, validateField } from '~/utils/formValidation'

const router = useRouter()
const capgo = useConsole()
const { t } = useI18n()
const captchaKey = ref(getRuntimeConfig().captchaKey)
const registerCaptcha = useConsoleTurnstileCaptcha(captchaKey)
const {
  turnstileToken,
  shouldBlockForCaptcha,
  handleCaptchaUnavailable,
  resetCaptchaWidget,
} = registerCaptcha
const isLoading = ref(false)
const email = ref('')
const password = ref('')
const usePassword = ref(false)
const submitted = ref(false)
const formErrors = ref<string[]>([])
const emailErrors = computed(() => validateField(email.value, [rules.required(t('email'), { trim: true }), rules.email()]))
const passwordErrors = computed(() => (usePassword.value
  ? validateField(password.value, [
      rules.required(t('password')),
      rules.length(t('password'), 6),
      rules.containsAlpha(t('password')),
      rules.containsUppercase(t('password')),
      rules.containsLowercase(t('password')),
      rules.containsNumeric(t('password')),
      rules.containsSymbol(t('password')),
    ])
  : []))

if (window.location.host === 'console.capgo.app') {
  // do not allow to register on webapp on production
  window.location.href = 'https://capgo.app/register/'
}

const REGISTER_ERROR_KEYS: Record<string, string> = {
  account_deleted: 'used-to-create',
  email_exists: 'register-email-exists',
  captcha_failed: 'captcha-fail',
  too_many_requests: 'register-too-many-requests',
}

async function registerErrorMessage(error: unknown): Promise<string> {
  const code = await getCapgoApiErrorCode(error)
  if (code === 'weak_password' && error instanceof FunctionsHttpError && error.context instanceof Response) {
    // The server explains which password rule failed (for example a leaked password).
    const body = await error.context.clone().json().catch(() => null)
    if (body && typeof body === 'object' && 'message' in body && typeof body.message === 'string')
      return body.message
  }
  return t((code && REGISTER_ERROR_KEYS[code]) || 'register-failed')
}

async function submit(form: { password?: string, email: string }) {
  if (isLoading.value)
    return
  if (shouldBlockForCaptcha()) {
    formErrors.value = [t('login-captcha-verifying')]
    return
  }

  isLoading.value = true
  try {
    const registered = await registerAccount(form.email, form.password, turnstileToken.value)
    const { error } = await capgo.auth.setSession(registered.session)
    if (error)
      throw error
  }
  catch (error) {
    const message = await registerErrorMessage(error)
    formErrors.value = [message]
    // The captcha token was spent on this attempt: get a fresh one so a retry can succeed.
    resetCaptchaWidget()
    // Re-enable only after the error is shown, so a quick second click cannot start another signup.
    isLoading.value = false
    return
  }

  // The account exists and the user is signed in from here on: a navigation problem is not a
  // signup failure. Keep the spinner until onboarding has loaded, and fall back to a full page
  // load if the in-app navigation fails.
  try {
    const failure = await router.push('/dashboard')
    if (failure)
      isLoading.value = false
  }
  catch (navigationError) {
    console.error('Navigation after registration failed', navigationError)
    window.location.assign('/dashboard')
  }
}

function signInWithGitHub() {
  if (isLoading.value)
    return
  isLoading.value = true
  const redirectUrl = new URL('/login', globalThis.location.origin)
  redirectUrl.searchParams.set('to', '/dashboard')
  void capgo.auth.signInWithOAuth({
    provider: 'github',
    options: { redirectTo: redirectUrl.toString() },
  })
}

function togglePasswordMode() {
  usePassword.value = !usePassword.value
  submitted.value = false
  formErrors.value = []
  if (!usePassword.value)
    password.value = ''
}

function onSubmit() {
  submitted.value = true
  formErrors.value = []
  if (emailErrors.value.length || passwordErrors.value.length)
    return
  return submit({
    email: email.value.trim(),
    ...(usePassword.value ? { password: password.value } : {}),
  })
}
</script>

<template>
  <AuthPageShell
    card-width-class="max-w-2xl"
    :card-kicker="t('register-heading')"
    :card-title="t('create-a-free-account')"
  >
    <form id="register-account" novalidate @submit.prevent="onSubmit">
      <div class="grid gap-4 text-slate-500 dark:text-slate-300 md:grid-cols-2">
        <div class="md:col-span-2">
          <ul v-if="formErrors.length" role="alert" data-test="form-error" class="mb-1.5">
            <li v-for="error in formErrors" :key="error" class="text-xs text-red-600 dark:text-red-400">
              {{ error }}
            </li>
          </ul>
        </div>

        <div class="md:col-span-2">
          <FormField
            v-model="email"
            type="email"
            name="email"
            :prefix-icon="IconEmail"
            autofocus
            autocomplete="email"
            inputmode="email"
            enterkeyhint="next"
            :errors="emailErrors"
            validation-visibility="submit"
            :submitted="submitted"
            :label="t('email')"
            data-test="email"
            outer-class="mb-0!"
          />
        </div>

        <div v-if="usePassword" class="md:col-span-2">
          <FormField
            v-model="password"
            type="password"
            name="password"
            :prefix-icon="IconPassword"
            autocomplete="new-password"
            :label="t('password')"
            data-test="password"
            :errors="passwordErrors"
            validation-visibility="dirty"
            :submitted="submitted"
            outer-class="mb-0!"
          />
        </div>

        <div class="md:col-span-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <p v-if="!usePassword" data-test="register-passwordless-hint">
            {{ t('register-passwordless-hint') }}
          </p>
          <button
            type="button"
            data-test="toggle-password-mode"
            :class="authInlineLinkClass"
            class="text-xs!"
            @click="togglePasswordMode"
          >
            {{ usePassword ? t('register-use-passwordless') : t('register-use-password') }}
          </button>
        </div>

        <p v-if="shouldBlockForCaptcha()" role="status" class="md:col-span-2 text-sm text-slate-600 dark:text-slate-300" data-test="register-captcha-verifying">
          {{ t('login-captcha-verifying') }}
        </p>

        <div v-if="captchaKey" class="md:col-span-2 overflow-hidden">
          <VueTurnstile
            :ref="(el) => { registerCaptcha.captchaComponent.value = el as typeof registerCaptcha.captchaComponent.value }"
            v-model="turnstileToken"
            size="flexible"
            :site-key="captchaKey"
            @error="handleCaptchaUnavailable('Turnstile error', $event)"
            @unsupported="handleCaptchaUnavailable('Turnstile unsupported')"
          />
        </div>

        <div class="md:col-span-2">
          <button
            :disabled="isLoading || shouldBlockForCaptcha()"
            type="submit"
            data-test="submit"
            :class="authPrimaryButtonClass"
          >
            <span v-if="!isLoading">{{ t('register-next') }}</span>
            <Spinner v-else size="w-5 h-5" color="fill-gray-100 text-white/70" />
          </button>
        </div>

        <div class="md:col-span-2 flex items-center gap-3 text-xs text-slate-400 dark:text-slate-500">
          <span class="h-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
          <span>{{ t('login-or') }}</span>
          <span class="h-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
        </div>

        <div class="md:col-span-2">
          <button
            type="button"
            data-test="register-github"
            :disabled="isLoading"
            :class="authSecondaryButtonClass"
            class="gap-2"
            @click="signInWithGitHub"
          >
            <svg class="h-5 w-5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path
                fill-rule="evenodd"
                clip-rule="evenodd"
                d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
              />
            </svg>
            <span>{{ t('continue-with-github') }}</span>
          </button>
        </div>

        <div class="md:col-span-2 text-center">
          <p class="text-xs leading-6 text-slate-500 dark:text-slate-400">
            {{ t('register-terms-disclaimer') }}
          </p>
        </div>

        <div class="md:col-span-2" :class="authPanelClass">
          <p class="text-sm text-slate-600 dark:text-slate-300">
            {{ t('already-account') }}
          </p>
          <router-link to="/login" :class="authInlineLinkClass">
            {{ t('log-in') }}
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
