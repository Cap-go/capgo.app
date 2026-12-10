<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { toast } from 'vue-sonner'
import IconKey from '~icons/heroicons/key'
import IconClose from '~icons/heroicons/x-mark'
import FormField from '~/components/forms/FormField.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { useConsole } from '~/services/console'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { useMainStore } from '~/stores/main'
import { rules, validateField } from '~/utils/formValidation'
import {
  dismissPasswordSetupPrompt,
  isPasswordSetupPromptDismissed,
  needsPasswordSetup,
  PASSWORD_RULES_ATTR,
  savePasswordToBrowserManager,
} from '~/utils/passwordSetup'

const { t } = useI18n()
const route = useRoute()
const capgo = useConsole()
const main = useMainStore()

const expanded = ref(false)
const dismissed = ref(false)
const isSaving = ref(false)
const requiresSetupEmail = ref(false)
const password = ref('')
const passwordConfirm = ref('')
const submitted = ref(false)
const formErrors = ref<string[]>([])
const captchaKey = ref(getRuntimeConfig().captchaKey)
const promptCaptcha = useConsoleTurnstileCaptcha(captchaKey, { enabled: () => expanded.value })
const {
  turnstileToken,
  shouldBlockForCaptcha,
  useCaptchaFallback,
  handleCaptchaUnavailable,
  resetCaptchaWidget,
  clearCaptchaInitTimeout,
} = promptCaptcha

const userEmail = computed(() => main.user?.email ?? main.auth?.email ?? '')
const userId = computed(() => main.auth?.id ?? main.user?.id ?? '')

watch(userId, (id) => {
  dismissed.value = isPasswordSetupPromptDismissed(id)
  expanded.value = false
  requiresSetupEmail.value = false
  password.value = ''
  passwordConfirm.value = ''
  submitted.value = false
  formErrors.value = []
}, { immediate: true })

watch(expanded, (isOpen) => {
  if (!isOpen) {
    requiresSetupEmail.value = false
    turnstileToken.value = ''
    clearCaptchaInitTimeout()
    formErrors.value = []
  }
})

const isHiddenRoute = computed(() =>
  route.path === '/onboarding'
  || route.path.startsWith('/onboarding/')
  || route.path.startsWith('/settings/account/change-password'),
)

const isVisible = computed(() =>
  Boolean(main.auth)
  && Boolean(userEmail.value)
  && needsPasswordSetup(main.auth)
  && !dismissed.value
  && !isHiddenRoute.value,
)

const passwordErrors = computed(() => validateField(password.value, [
  rules.required(t('password')),
  rules.length(t('password'), 6),
  rules.containsAlpha(t('password')),
  rules.containsUppercase(t('password')),
  rules.containsLowercase(t('password')),
  rules.containsNumeric(t('password')),
  rules.containsSymbol(t('password')),
]))

const passwordConfirmErrors = computed(() => validateField(passwordConfirm.value, [
  rules.required(t('password-confirmatio')),
  rules.confirm(t('password-confirmatio'), () => password.value),
]))

function dismissPrompt() {
  dismissed.value = true
  dismissPasswordSetupPrompt(userId.value)
}

function applyLocalPasswordMetadata() {
  if (!main.auth)
    return
  main.auth = {
    ...main.auth,
    user_metadata: {
      ...main.auth.user_metadata,
      signup_auth_method: 'password',
      password_set_at: new Date().toISOString(),
    },
  }
}

function formatResetEmailError(resetError: { code?: string, message?: string }) {
  const isCaptchaError = resetError.code === 'captcha_failed'
    || resetError.message?.toLowerCase().includes('captcha')
  if (isCaptchaError)
    return t('captcha-fail')
  return resetError.message || t('account-password-error')
}

async function sendPasswordSetupEmail(email: string) {
  const redirectTo = `${window.location.origin}/onboarding/set_password`
  if (useCaptchaFallback()) {
    const { error: fallbackError } = await requestConsoleCaptchaFallbackEmail(email, 'recover', redirectTo)
    if (fallbackError) {
      formErrors.value = [t('account-password-error')]
      return
    }
    toast.success(t('passwordless-setup-link-sent'))
    dismissPrompt()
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

  toast.success(t('passwordless-setup-link-sent'))
  dismissPrompt()
}

async function saveNewPassword() {
  const newPassword = password.value
  const email = userEmail.value
  const { data, error } = await capgo.auth.updateUser({
    password: newPassword,
    data: {
      signup_auth_method: 'password',
      password_set_at: new Date().toISOString(),
    },
  })

  if (error) {
    if (error.code === 'current_password_required' || error.code === 'reauthentication_needed') {
      requiresSetupEmail.value = true
      await sendPasswordSetupEmail(email)
      return
    }
    formErrors.value = [error.message || t('account-password-error')]
    return
  }

  await savePasswordToBrowserManager(email, newPassword)

  if (data?.user)
    main.auth = data.user
  else
    applyLocalPasswordMetadata()

  toast.success(t('changed-password-suc'))
  password.value = ''
  passwordConfirm.value = ''
  expanded.value = false
}

async function onSubmit() {
  submitted.value = true
  formErrors.value = []
  if (isSaving.value)
    return

  if (requiresSetupEmail.value) {
    isSaving.value = true
    try {
      await sendPasswordSetupEmail(userEmail.value)
    }
    catch (err) {
      console.error('Failed to send password setup email from prompt', err)
      formErrors.value = [t('account-password-error')]
    }
    finally {
      isSaving.value = false
    }
    return
  }

  if (passwordErrors.value.length || passwordConfirmErrors.value.length)
    return

  isSaving.value = true
  try {
    await saveNewPassword()
  }
  catch (err) {
    console.error('Failed to set password from prompt', err)
    formErrors.value = [t('account-password-error')]
  }
  finally {
    isSaving.value = false
  }
}
</script>

<template>
  <aside
    v-if="isVisible"
    data-test="set-password-prompt"
    :aria-label="t('passwordless-set-password-heading')"
    class="relative z-20 w-full shrink-0 border-b border-slate-200 bg-white px-4 py-3 text-slate-800 shadow-xs dark:border-slate-700 dark:bg-slate-800/95 dark:text-slate-100 sm:px-6"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex min-w-0 items-center gap-3">
        <span class="hidden h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-500/10 text-blue-600 ring-1 ring-blue-500/20 dark:text-blue-400 sm:flex">
          <IconKey class="h-4 w-4" aria-hidden="true" />
        </span>
        <div class="min-w-0">
          <p class="text-sm font-semibold">
            {{ t('password-setup-prompt-title') }}
          </p>
          <p class="text-xs text-slate-500 dark:text-slate-400">
            {{ t('password-setup-prompt-description') }}
          </p>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <button
          v-if="!expanded"
          type="button"
          data-test="open-password-setup-form"
          class="d-btn d-btn-primary d-btn-sm"
          @click="expanded = true"
        >
          {{ t('passwordless-set-password-heading') }}
        </button>
        <router-link
          to="/onboarding/set_password"
          data-test="password-setup-full-page-link"
          class="d-btn d-btn-ghost d-btn-sm hidden sm:inline-flex"
        >
          {{ t('password-setup-open-page') }}
        </router-link>
        <button
          type="button"
          data-test="dismiss-password-setup"
          class="d-btn d-btn-ghost d-btn-sm d-btn-square"
          :aria-label="t('dismiss')"
          @click="dismissPrompt"
        >
          <IconClose class="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>

    <form
      v-if="expanded"
      method="post"
      autocomplete="on"
      novalidate
      data-test="password-setup-form"
      class="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700"
      @submit.prevent="onSubmit"
    >
      <!-- Bound to the exact account email so browser & third-party password managers save the credential properly. -->
      <label for="password-setup-prompt-username" class="sr-only">{{ t('email') }}</label>
      <input
        id="password-setup-prompt-username"
        type="email"
        name="username"
        autocomplete="username"
        :value="userEmail"
        readonly
        class="sr-only"
        tabindex="-1"
        aria-hidden="true"
      >
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-start">
        <FormField
          v-model="password"
          type="password"
          name="password"
          autocomplete="new-password"
          :passwordrules="PASSWORD_RULES_ATTR"
          :disabled="isSaving"
          :label="t('password')"
          :placeholder="t('password-placeholder')"
          :errors="passwordErrors"
          :submitted="submitted"
          validation-visibility="dirty"
          data-test="prompt-new-password"
          outer-class="mb-0!"
        />
        <FormField
          v-model="passwordConfirm"
          type="password"
          name="password_confirm"
          autocomplete="new-password"
          :disabled="isSaving"
          :label="t('confirm-password')"
          :placeholder="t('confirm-password')"
          :errors="passwordConfirmErrors"
          :submitted="submitted"
          validation-visibility="dirty"
          data-test="prompt-confirm-password"
          outer-class="mb-0!"
        />
        <div class="flex items-center gap-2 lg:pt-6">
          <button
            type="submit"
            data-test="prompt-save-password"
            class="d-btn d-btn-primary"
            :disabled="isSaving || (requiresSetupEmail && shouldBlockForCaptcha())"
          >
            <Spinner v-if="isSaving" size="w-4 h-4" />
            <span v-else>{{ requiresSetupEmail ? t('passwordless-send-setup-link') : t('save') }}</span>
          </button>
          <button
            type="button"
            class="d-btn d-btn-ghost"
            :disabled="isSaving"
            @click="expanded = false"
          >
            {{ t('cancel') }}
          </button>
        </div>
      </div>
      <div v-if="captchaKey && !useCaptchaFallback()" class="mt-3 overflow-hidden">
        <VueTurnstile
          :ref="(el) => { promptCaptcha.captchaComponent.value = el as typeof promptCaptcha.captchaComponent.value }"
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
        class="mt-2 text-xs text-slate-600 dark:text-slate-300"
      >
        {{ t('login-captcha-verifying') }}
      </p>
      <ul v-if="formErrors.length" role="alert" class="mt-2">
        <li v-for="err in formErrors" :key="err" class="text-xs text-red-600 dark:text-red-400">
          {{ err }}
        </li>
      </ul>
    </form>
  </aside>
</template>
