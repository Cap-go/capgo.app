<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { toast } from 'vue-sonner'
import PasswordSetupTurnstile from '~/components/auth/PasswordSetupTurnstile.vue'
import FormField from '~/components/forms/FormField.vue'
import { usePasswordSetupRecovery } from '~/composables/usePasswordSetupRecovery'
import IconKey from '~/icons/key.svg?component'
import IconClose from '~/icons/x.svg?component'
import { useConsole } from '~/services/console'
import { useMainStore } from '~/stores/main'
import { rules, validateField } from '~/utils/formValidation'
import {
  applyPasswordSetMetadataToUser,
  buildPasswordSetMetadata,
  dismissPasswordSetupPrompt,
  isPasswordSetupPromptDismissed,
  needsPasswordSetup,
  PASSWORD_RULES_ATTR,
  requiresRecoveryForPasswordSetup,
  savePasswordToBrowserManager,
} from '~/utils/passwordSetup'

const { t } = useI18n()
const route = useRoute()
const capgo = useConsole()
const main = useMainStore()

const expanded = ref(false)
const dismissed = ref(false)
const isSaving = ref(false)
const password = ref('')
const passwordConfirm = ref('')
const submitted = ref(false)
const formErrors = ref<string[]>([])

const userEmail = computed(() => main.auth?.email ?? (main.user?.id === main.auth?.id ? main.user?.email : undefined) ?? '')
const userId = computed(() => main.auth?.id ?? main.user?.id ?? '')

function dismissPrompt() {
  dismissed.value = true
  dismissPasswordSetupPrompt(userId.value)
}

function dismissPromptForRequest(requestedUserId: string) {
  // Only dismiss for the account that requested the setup email.
  if (!requestedUserId || requestedUserId !== userId.value)
    return
  dismissed.value = true
  dismissPasswordSetupPrompt(requestedUserId)
}

const recovery = usePasswordSetupRecovery({
  redirectPath: '/onboarding/set_password',
  captchaEnabled: () => expanded.value,
  onError: (message) => {
    formErrors.value = [message]
  },
  getRequestScope: () => ({ userId: userId.value, authGeneration: main.authGeneration }),
  isSameRequestScope: (a, b) => a.userId === b.userId && a.authGeneration === b.authGeneration,
  onSent: requestScope => dismissPromptForRequest(requestScope.userId),
})
const {
  requiresSetupEmail,
  isSendingSetupLink,
  shouldBlockForCaptcha,
  useCaptchaFallback,
  sendPasswordSetupEmail,
  resetRecoveryState,
} = recovery

let activeSaveId = 0

function isCurrentAuthSession(submittedUserId: string, submittedAuthGeneration: number) {
  return main.authGeneration === submittedAuthGeneration
    && main.auth?.id === submittedUserId
    && userId.value === submittedUserId
}

watch([userId, () => main.authGeneration], ([id], [prevId]) => {
  activeSaveId += 1
  isSaving.value = false
  if (id !== prevId) {
    dismissed.value = isPasswordSetupPromptDismissed(id)
    expanded.value = false
    resetRecoveryState()
    password.value = ''
    passwordConfirm.value = ''
    submitted.value = false
    formErrors.value = []
  }
}, { immediate: true })

watch(expanded, (isOpen) => {
  if (!isOpen) {
    resetRecoveryState()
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

async function saveNewPassword(submittedUserId: string, submittedAuthGeneration: number) {
  const newPassword = password.value
  const email = userEmail.value
  const passwordSetMetadata = buildPasswordSetMetadata()
  const { data, error } = await capgo.auth.updateUser({
    password: newPassword,
    data: passwordSetMetadata,
  })

  if (!isCurrentAuthSession(submittedUserId, submittedAuthGeneration))
    return

  if (error) {
    if (requiresRecoveryForPasswordSetup(error)) {
      requiresSetupEmail.value = true
      await sendPasswordSetupEmail(email)
      return
    }
    formErrors.value = [error.message || t('account-password-error')]
    return
  }

  await savePasswordToBrowserManager(email, newPassword)

  if (!isCurrentAuthSession(submittedUserId, submittedAuthGeneration))
    return

  const sessionResult = typeof capgo.auth.getSession === 'function'
    ? await capgo.auth.getSession()
    : null
  const currentSessionUserId = sessionResult?.data?.session?.user?.id
  if (currentSessionUserId && currentSessionUserId !== submittedUserId)
    return
  if (!isCurrentAuthSession(submittedUserId, submittedAuthGeneration))
    return

  if (data?.user) {
    if (data.user.id === submittedUserId)
      main.auth = data.user
  }
  else if (main.auth) {
    main.auth = applyPasswordSetMetadataToUser(main.auth, passwordSetMetadata) ?? main.auth
  }

  toast.success(t('changed-password-suc'))
  password.value = ''
  passwordConfirm.value = ''
  expanded.value = false
}

async function onSubmit() {
  submitted.value = true
  formErrors.value = []
  if (isSaving.value || isSendingSetupLink.value)
    return

  if (requiresSetupEmail.value) {
    await sendPasswordSetupEmail(userEmail.value)
    return
  }

  if (passwordErrors.value.length || passwordConfirmErrors.value.length)
    return

  const submittedUserId = userId.value
  const submittedAuthGeneration = main.authGeneration
  const saveId = ++activeSaveId
  isSaving.value = true
  try {
    await saveNewPassword(submittedUserId, submittedAuthGeneration)
  }
  catch (err) {
    console.error('Failed to set password from prompt', err)
    if (saveId === activeSaveId && isCurrentAuthSession(submittedUserId, submittedAuthGeneration))
      formErrors.value = [t('account-password-error')]
  }
  finally {
    if (saveId === activeSaveId)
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
            :disabled="isSaving || isSendingSetupLink || (requiresSetupEmail && shouldBlockForCaptcha())"
          >
            <Spinner v-if="isSaving || isSendingSetupLink" size="w-4 h-4" />
            <span v-else>{{ requiresSetupEmail ? t('passwordless-send-setup-link') : t('save') }}</span>
          </button>
          <button
            type="button"
            class="d-btn d-btn-ghost"
            :disabled="isSaving || isSendingSetupLink"
            @click="expanded = false"
          >
            {{ t('cancel') }}
          </button>
        </div>
      </div>
      <PasswordSetupTurnstile :recovery="recovery" class="mt-3" />
      <output
        v-if="requiresSetupEmail && shouldBlockForCaptcha() && !useCaptchaFallback()"
        data-test="password-setup-captcha-verifying"
        class="mt-2 block text-xs text-slate-600 dark:text-slate-300"
      >
        {{ t('login-captcha-verifying') }}
      </output>
      <ul v-if="formErrors.length" role="alert" class="mt-2">
        <li v-for="err in formErrors" :key="err" class="text-xs text-red-600 dark:text-red-400">
          {{ err }}
        </li>
      </ul>
    </form>
  </aside>
</template>
