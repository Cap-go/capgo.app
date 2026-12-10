<script setup lang="ts">
import type { Ref } from 'vue'
import type { Factor } from '~/services/consoleClient'
import type { LoginAuthStatus } from '~/utils/loginActions'
import { Capacitor } from '@capacitor/core'
import dayjs from 'dayjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import IconRollback from '~icons/heroicons/arrow-uturn-left'
import IconDevice from '~icons/heroicons/device-phone-mobile'
import IconTeam from '~icons/heroicons/user-group'
import IconScanQrCode from '~icons/lucide/scan-qr-code'
import IconEmail from '~icons/oui/email'
import IconPassword from '~icons/ph/key'
import IconMfa from '~icons/simple-icons/2fas'
import FormField from '~/components/forms/FormField.vue'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { autoAuth, getConsoleApiHost, hashEmail, useConsole } from '~/services/console'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { hideLoader } from '~/services/loader'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { openSupport } from '~/services/support'
import { isCapgoDomainReferrer, isDirectLoginLanding } from '~/utils/capgoReferrer'
import { waitForTurnstileToken } from '~/utils/consoleTurnstileCaptcha'
import { rules, validateField } from '~/utils/formValidation'
import { getLoginActionVisibility } from '~/utils/loginActions'
import { validateRedirectPath } from '~/utils/safeRedirect'

const route = useRoute('/login')
const capgo = useConsole()
const isLoading = ref(false)
const isMobile = ref(Capacitor.isNativePlatform())
const captchaKey = ref(getRuntimeConfig().captchaKey)
const statusAuth: Ref<LoginAuthStatus> = ref('login')
const loginCaptcha = useConsoleTurnstileCaptcha(captchaKey, { enabled: () => statusAuth.value === 'login' })
const {
  turnstileToken,
  shouldBlockForCaptcha,
  useCaptchaFallback,
  handleCaptchaUnavailable,
  resetCaptchaWidget,
  scheduleCaptchaInitTimeout,
} = loginCaptcha
const mfaLoginFactor: Ref<Factor | null> = ref(null)
const mfaChallengeId: Ref<string> = ref('')
const mfaCode = ref('')
const querySessionAccessToken = ref('')
const querySessionRefreshToken = ref('')
const hasQuerySession = ref(false)
const router = useRouter()
const { t } = useI18n()
const captchaLoginRetried = ref(false)
const magicLinkSending = ref(false)
const magicLinkSent = ref(false)

// Keep email, password, and OTP in one form so password managers can fill them
// with a single biometric prompt. Password stays hidden until the domain is
// known not to enforce SSO. Optional SSO still shows password login.
const emailForLogin = ref('')
const hasSso = ref(false)
const enforceSso = ref(false)
const lastCheckedEmail = ref('')
const passwordPathReady = ref(false)
const domainCheckTimeoutMs = 5000
const domainCheckDebounceMs = 350
const isCheckingSavedSession = ref(true)
// A saved session usually means auto-login: show a sign-in status instead of flashing the form.
const hasStoredSession = (() => {
  try {
    return Object.keys(globalThis.localStorage ?? {}).some(key => /^sb-.+-auth-token$/.test(key))
  }
  catch {
    return false
  }
})()
const showSigningIn = computed(() => hasStoredSession && isCheckingSavedSession.value)
const profileUnavailable = computed(() => route.query.profile_unavailable === '1')
let domainCheckTimer: ReturnType<typeof setTimeout> | null = null
let domainCheckSeq = 0

const version = import.meta.env.VITE_APP_VERSION
const isLoginStep = computed(() => statusAuth.value === 'login')
const loginActionVisibility = computed(() => getLoginActionVisibility(statusAuth.value, passwordPathReady.value))
const mfaRegex = /^(?:\d{6}|\d{3} \d{3})$/
const loginPassword = ref('')
const submitted = ref(false)
const formErrors = ref<string[]>([])
const emailErrors = computed(() => (isLoginStep.value
  ? validateField(emailForLogin.value, [rules.required(t('email'), { trim: true }), rules.email()])
  : []))
const passwordErrors = computed(() => (passwordPathReady.value
  ? validateField(loginPassword.value, [rules.required(t('password'), { trim: true })])
  : []))
const mfaErrors = computed(() => (statusAuth.value === '2fa'
  ? validateField(mfaCode.value, [rules.required(t('2fa-code')), rules.matches(mfaRegex, t('login-2fa-code-invalid'))])
  : []))
const autofillPreserveHiddenStyle = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  opacity: '0',
  overflow: 'hidden',
  pointerEvents: 'none',
} as const
const shouldBlockForCaptchaComputed = computed(() => shouldBlockForCaptcha())
const showCaptchaVerifying = computed(() => shouldBlockForCaptchaComputed.value && !useCaptchaFallback())
const loginHeroChips = computed(() => [
  t('login-chip-live-updates'),
  t('login-chip-release-analytics'),
  t('login-chip-channel-control'),
])
const loginHeroHighlights = computed(() => [
  {
    icon: IconRollback,
    title: t('login-highlight-rollouts-title'),
    description: t('login-highlight-rollouts-description'),
  },
  {
    icon: IconDevice,
    title: t('login-highlight-observability-title'),
    description: t('login-highlight-observability-description'),
  },
  {
    icon: IconTeam,
    title: t('login-highlight-team-title'),
    description: t('login-highlight-team-description'),
  },
])
const authCardShellClass = [
  'rounded-none border-0 bg-transparent p-0 shadow-none backdrop-blur-0',
  'sm:rounded-[1.75rem] sm:border sm:border-slate-200/75 sm:bg-[linear-gradient(180deg,rgba(255,255,255,0.94)_0%,rgba(255,255,255,0.84)_100%)]',
  'sm:p-7 sm:shadow-[0_34px_80px_-42px_rgba(15,23,42,0.5)] sm:backdrop-blur-[18px]',
  'sm:dark:border-slate-600/70 sm:dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.88)_0%,rgba(15,23,42,0.7)_100%)]',
].join(' ')
const authCardHeaderClass = 'flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'
const authStepCardClass = 'min-w-0'
const authCardBodyClass = 'py-1'
const authPanelClass = 'flex flex-wrap items-center justify-center gap-x-2 gap-y-1 border-t border-slate-200/70 pt-4 text-center text-sm dark:border-slate-700/80'
const authPrimaryButtonClass = [
  'inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-4 text-base font-semibold text-white',
  'bg-[linear-gradient(135deg,rgba(36,67,102,1)_0%,rgba(12,110,184,1)_100%)] shadow-[0_20px_38px_-26px_rgba(17,158,255,0.85)]',
  'transition duration-200 hover:-translate-y-0.5 hover:brightness-105',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--color-azure-500)]',
  'disabled:pointer-events-none disabled:opacity-60',
].join(' ')
const authSecondaryButtonClass = [
  'inline-flex w-full items-center justify-center rounded-xl border border-slate-400/55 bg-white/92 px-4 py-4 text-base font-semibold text-slate-700',
  'transition duration-200 hover:border-[rgba(17,158,255,0.45)] hover:bg-slate-100/95',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--color-azure-500)]',
  'dark:border-slate-600/90 dark:bg-slate-950/85 dark:text-slate-200 dark:hover:bg-slate-800/95',
  'disabled:pointer-events-none disabled:opacity-60',
].join(' ')
const authInlineLinkClass = [
  'inline-flex min-h-6 items-center justify-center gap-1 border-none bg-transparent p-0 text-[0.95rem] font-semibold text-[rgb(255,114,17)]',
  'transition-colors duration-200 hover:text-[rgb(235,94,0)]',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--color-azure-500)]',
].join(' ')
const authGhostButtonClass = [
  'rounded-full px-4 py-[0.55rem] text-[0.95rem] font-medium text-slate-500 transition-colors duration-200',
  'hover:bg-slate-200/75 hover:text-slate-800 dark:text-slate-300 dark:hover:bg-slate-800/85 dark:hover:text-white',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-[var(--color-azure-500)]',
].join(' ')

const registerUrl = globalThis.location.host === 'console.capgo.app' ? 'https://capgo.app/register/' : `/register/`

function focusLoginEmailInput(attempt = 0) {
  globalThis.setTimeout(() => {
    const emailInput = document.querySelector<HTMLInputElement>('input#login-email, #login-email input, input[data-test="email"]')
    if (!emailInput || emailInput.disabled) {
      if (attempt < 8)
        focusLoginEmailInput(attempt + 1)
      return
    }

    emailInput.focus()
    emailInput.select()

    if (document.activeElement !== emailInput && attempt < 8)
      focusLoginEmailInput(attempt + 1)
  }, attempt === 0 ? 240 : 100)
}

watch(statusAuth, (status) => {
  if (status === 'login')
    scheduleCaptchaInitTimeout()
}, { immediate: true })

onBeforeUnmount(() => {
  if (domainCheckTimer)
    clearTimeout(domainCheckTimer)
})

async function signInWithPasswordOnce(form: { email: string, password: string }) {
  return await capgo.auth.signInWithPassword({
    email: form.email,
    password: form.password,
    options: {
      captchaToken: turnstileToken.value,
    },
  })
}

async function sendMagicLinkFallback() {
  const email = emailForLogin.value.trim()
  if (!email || magicLinkSending.value)
    return
  if (emailErrors.value.length) {
    submitted.value = true
    return
  }

  magicLinkSending.value = true
  magicLinkSent.value = false
  try {
    const { error } = await requestConsoleCaptchaFallbackEmail(email, 'magic_link')
    if (error) {
      toast.error(t('email-otp-send-failed'))
      return
    }
    magicLinkSent.value = true
    toast.success(t('login-magic-link-sent'))
  }
  finally {
    magicLinkSending.value = false
  }
}

async function requestMagicLinkOtp(email: string, emailRedirectTo: string) {
  const sendOnce = () => capgo.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: false,
      emailRedirectTo,
      captchaToken: turnstileToken.value,
    },
  })

  const initial = await sendOnce()
  if (initial.error?.code !== 'captcha_failed' || captchaLoginRetried.value)
    return initial

  captchaLoginRetried.value = true
  resetCaptchaWidget()
  try {
    await waitForTurnstileToken(() => turnstileToken.value)
    return await sendOnce()
  }
  catch {
    return { data: null, error: { code: 'captcha_failed', message: t('captcha-fail') } }
  }
}

function reportMagicLinkError(error: { code?: string, message?: string }) {
  const isCaptcha = error.code === 'captcha_failed' || error.message?.includes('captcha')
  const message = isCaptcha ? t('captcha-fail') : (error.message || t('email-otp-send-failed'))
  toast.error(isCaptcha ? t('captcha-fail') : t('email-otp-send-failed'))
  formErrors.value = [message]
}

async function sendMagicLink() {
  const email = emailForLogin.value.trim()
  if (magicLinkSending.value || isLoading.value)
    return
  if (!email || emailErrors.value.length) {
    submitted.value = true
    return
  }

  formErrors.value = []
  magicLinkSending.value = true
  magicLinkSent.value = false
  try {
    try {
      await ensureSsoChecked(email)
    }
    catch (error) {
      console.error('SSO domain check failed', error)
    }
    if (enforceSso.value) {
      magicLinkSending.value = false
      await handleSsoLogin()
      return
    }

    if (useCaptchaFallback()) {
      magicLinkSending.value = false
      await sendMagicLinkFallback()
      return
    }

    if (shouldBlockForCaptchaComputed.value) {
      formErrors.value = [t('login-captcha-verifying')]
      return
    }

    const redirectUrl = new URL('/login', globalThis.location.origin)
    if (route.query.to && typeof route.query.to === 'string') {
      redirectUrl.searchParams.set('to', validateRedirectPath(route.query.to))
    }

    const { error } = await requestMagicLinkOtp(email, redirectUrl.toString())
    resetCaptchaWidget()
    if (error) {
      reportMagicLinkError(error)
      return
    }

    captchaLoginRetried.value = false
    magicLinkSent.value = true
    toast.success(t('login-magic-link-sent'))
  }
  finally {
    magicLinkSending.value = false
  }
}

async function nextLogin() {
  const redirectTarget = typeof route.query.to === 'string'
    ? validateRedirectPath(route.query.to)
    : '/dashboard'
  await router.replace(redirectTarget)
  setTimeout(async () => {
    isLoading.value = false
  }, 500)
}

async function logoutFromProfileRecovery() {
  if (isLoading.value)
    return
  isLoading.value = true
  try {
    const { error } = await capgo.auth.signOut()
    if (error)
      throw error
    await router.replace('/login')
  }
  catch (error) {
    console.error('Failed to sign out from account recovery', error)
    toast.error(t('cannot-sign-off'))
  }
  finally {
    isLoading.value = false
  }
}

async function checkMfa() {
  const { data: mfaFactors, error: mfaError } = await capgo.auth.mfa.listFactors()
  if (mfaError) {
    // End the spinner too, or the sign-in button stays disabled with no way to retry.
    isLoading.value = false
    formErrors.value = [t('something-went-wrong-try-again-later')]
    console.error('Cannot get MFA factors', mfaError)
    return false
  }

  const unverified = mfaFactors.all.filter(factor => factor.status === 'unverified')
  if (unverified && unverified.length > 0) {
    console.log(`Found ${unverified.length} unverified MFA factors, removing all`)
    const responses = await Promise.all(unverified.map(factor => capgo.auth.mfa.unenroll({ factorId: factor.id })))

    responses.filter(res => !!res.error).forEach((res) => {
      console.error('Failed to unregister', res.error)
    })
  }

  const mfaFactor = mfaFactors?.all.find(factor => factor.status === 'verified')
  const hasMfa = !!mfaFactor

  if (hasMfa) {
    mfaLoginFactor.value = mfaFactor
    const { data: challenge, error: errorChallenge } = await capgo.auth.mfa.challenge({ factorId: mfaFactor.id })
    if (errorChallenge) {
      isLoading.value = false
      formErrors.value = [t('something-went-wrong-try-again-later')]
      console.error('Cannot challenge mfa', errorChallenge)
      return false
    }

    mfaChallengeId.value = challenge.id
    statusAuth.value = '2fa'
    isLoading.value = false
    await nextTick()
    if (mfaRegex.test(mfaCode.value))
      await handleMfaSubmit({ code: mfaCode.value })
  }
  else {
    await nextLogin()
  }
  return true
}

async function checkReviewAccount(form: { email: string }) {
  // this is a review account, we need to check if the user is banned for Apple and Google to check delete feature
  const { data: userPreData, error: userPreError } = await capgo.from('users').select('ban_time').eq('email', form.email).single()
  if (!userPreData && userPreError) {
    isLoading.value = false
    console.error('error', userPreError)
    formErrors.value = [userPreError.message]
    toast.error(t('failed-to-get-user'))
    return
  }

  if (!!userPreData.ban_time && dayjs().isBefore(userPreData.ban_time)) {
    isLoading.value = false
    formErrors.value = ['Invalid login credentials']
    toast.error(t('failed-to-get-user'))
  }
}

async function login(form: { email: string, password: string }) {
  const hashedEmail = await hashEmail(form.email)
  const { data: deleted, error: errorDeleted } = await capgo
    .rpc('is_not_deleted', { email_check: hashedEmail })
  if (errorDeleted) {
    console.error(errorDeleted)
    isLoading.value = false
    formErrors.value = [errorDeleted.message]
    return
  }

  if (!deleted) {
    toast.error(t('used-to-create'))
    isLoading.value = false
    formErrors.value = [t('used-to-create')]
    return
  }
  if (useCaptchaFallback()) {
    isLoading.value = false
    formErrors.value = [t('login-captcha-fallback-required')]
    return
  }

  if (shouldBlockForCaptchaComputed.value) {
    isLoading.value = false
    formErrors.value = [t('login-captcha-verifying')]
    return
  }

  let { error } = await signInWithPasswordOnce(form)
  if (error?.code === 'captcha_failed' && !captchaLoginRetried.value) {
    captchaLoginRetried.value = true
    resetCaptchaWidget()
    try {
      await waitForTurnstileToken(() => turnstileToken.value)
      ;({ error } = await signInWithPasswordOnce(form))
    }
    catch {
      isLoading.value = false
      toast.error(t('captcha-fail'))
      formErrors.value = [t('captcha-fail')]
      return
    }
  }

  if (error) {
    isLoading.value = false
    const isExpectedAuthError = error.code === 'invalid_credentials'
      || error.code === 'captcha_failed'
    if (!isExpectedAuthError)
      console.error('Login failed', error)
    formErrors.value = [error.message]
    if (error.code === 'invalid_credentials' || error.message.includes('Invalid login credentials'))
      resetCaptchaWidget()
    if (error.code === 'captcha_failed' || error.message.includes('captcha')) {
      resetCaptchaWidget()
      toast.error(t('captcha-fail'))
    }
    else {
      toast.error(t('invalid-auth'))
    }

    return
  }

  captchaLoginRetried.value = false

  if (form.email.endsWith('review@capgo.app') && Capacitor.isNativePlatform()) {
    await checkReviewAccount(form)
  }

  await checkMfa()
}

async function checkDomain(email: string): Promise<{ has_sso: boolean, enforce_sso?: boolean, provider_id?: string, org_id?: string }> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), domainCheckTimeoutMs)
  try {
    const { data: sessionData } = await capgo.auth.getSession()
    const token = sessionData?.session?.access_token

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }

    const response = await fetch(`${getConsoleApiHost()}/private/sso/check-domain`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email }),
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(`SSO domain check failed: ${response.status}`)
    }

    return await response.json()
  }
  finally {
    clearTimeout(timeout)
  }
}

function isCompletableEmail(email: string) {
  const trimmed = email.trim()
  const at = trimmed.indexOf('@')
  if (at <= 0 || trimmed.includes(' '))
    return false
  const domain = trimmed.slice(at + 1)
  const dot = domain.indexOf('.')
  return dot > 0 && dot < domain.length - 1
}

function isCurrentDomainCheck(seq: number, email: string) {
  return seq === domainCheckSeq && email === emailForLogin.value.trim()
}

async function refreshSsoForEmail(email: string) {
  const trimmed = email.trim()
  const seq = ++domainCheckSeq
  try {
    const result = await checkDomain(trimmed)
    if (!isCurrentDomainCheck(seq, trimmed))
      return
    hasSso.value = result.has_sso
    enforceSso.value = result.has_sso && result.enforce_sso === true
    lastCheckedEmail.value = trimmed
    passwordPathReady.value = !enforceSso.value
  }
  catch (error) {
    if (!isCurrentDomainCheck(seq, trimmed))
      return
    console.error('SSO domain check failed', error)
    hasSso.value = false
    enforceSso.value = false
    lastCheckedEmail.value = ''
    passwordPathReady.value = true
  }
}

async function ensureSsoChecked(email: string) {
  const trimmed = email.trim()
  if (lastCheckedEmail.value === trimmed)
    return
  if (domainCheckTimer) {
    clearTimeout(domainCheckTimer)
    domainCheckTimer = null
  }
  await refreshSsoForEmail(trimmed)
}

watch(emailForLogin, (email) => {
  ++domainCheckSeq
  const trimmed = email.trim()
  const domain = trimmed.split('@')[1] || ''
  const lastDomain = lastCheckedEmail.value.split('@')[1] || ''

  if (domainCheckTimer) {
    clearTimeout(domainCheckTimer)
    domainCheckTimer = null
  }

  if (!isCompletableEmail(trimmed)) {
    hasSso.value = false
    enforceSso.value = false
    passwordPathReady.value = false
    lastCheckedEmail.value = ''
    return
  }

  if (lastCheckedEmail.value === trimmed) {
    passwordPathReady.value = !enforceSso.value
    return
  }

  if (domain !== lastDomain) {
    hasSso.value = false
    enforceSso.value = false
    passwordPathReady.value = false
    lastCheckedEmail.value = ''
  }

  domainCheckTimer = setTimeout(() => {
    void refreshSsoForEmail(trimmed)
  }, domainCheckDebounceMs)
})

async function handleLoginSubmit(form: { email: string, password: string, code?: string }) {
  if (statusAuth.value === '2fa') {
    await handleMfaSubmit({ code: form.code || mfaCode.value })
    return
  }

  if (shouldBlockForCaptchaComputed.value) {
    formErrors.value = [t('login-captcha-verifying')]
    return
  }

  isLoading.value = true
  const email = form.email.trim()
  emailForLogin.value = email

  try {
    await ensureSsoChecked(email)
  }
  catch (error) {
    console.error('SSO domain check failed', error)
  }

  if (enforceSso.value) {
    await handleSsoLogin()
    return
  }

  await login({ email, password: form.password })
}

function handleGitHubLogin() {
  if (isLoading.value || isCheckingSavedSession.value)
    return
  isLoading.value = true
  const redirectUrl = new URL('/login', globalThis.location.origin)
  if (route.query.to && typeof route.query.to === 'string') {
    redirectUrl.searchParams.set('to', validateRedirectPath(route.query.to))
  }
  void capgo.auth.signInWithOAuth({
    provider: 'github',
    options: { redirectTo: redirectUrl.toString() },
  })
}

async function handleSsoLogin() {
  if (shouldBlockForCaptchaComputed.value) {
    isLoading.value = false
    return
  }

  isLoading.value = true
  await ensureSsoChecked(emailForLogin.value)
  if (!hasSso.value) {
    isLoading.value = false
    return
  }

  const domain = emailForLogin.value.split('@')[1]

  try {
    const redirectUrl = new URL('/sso-callback', globalThis.location.origin)
    if (route.query.to && typeof route.query.to === 'string') {
      redirectUrl.searchParams.set('to', validateRedirectPath(route.query.to))
    }

    const { data, error } = await capgo.auth.signInWithSSO({
      domain,
      options: {
        redirectTo: redirectUrl.toString(),
        captchaToken: turnstileToken.value,
      },
    })

    if (error) {
      console.error('SSO login error', error)
      resetCaptchaWidget()
      if (error.message.includes('captcha')) {
        toast.error(t('captcha-fail'))
      }
      else {
        toast.error(t('invalid-auth'))
      }
      isLoading.value = false
      return
    }

    if (data?.url) {
      globalThis.location.href = data.url
    }
  }
  catch (err) {
    console.error('SSO login error', err)
    resetCaptchaWidget()
    toast.error(t('invalid-auth'))
    isLoading.value = false
  }
}

async function handleMfaSubmit(form: { code: string }) {
  isLoading.value = true
  const verify = await capgo.auth.mfa.verify({
    factorId: mfaLoginFactor.value!.id!,
    challengeId: mfaChallengeId.value!,
    code: form.code.replaceAll(' ', ''),
  })

  if (verify.error) {
    toast.error(t('invalid-mfa-code'))
    console.error('verify error', verify.error)
    isLoading.value = false
  }
  else {
    await nextLogin()
    isLoading.value = false
  }
}

async function goToForgotPassword() {
  await router.push({
    path: '/forgot_password',
    state: emailForLogin.value ? { resetEmail: emailForLogin.value } : undefined,
  })
}

async function checkAuthUser() {
  const { data: mfaData, error: mfaError } = await capgo.auth.mfa.getAuthenticatorAssuranceLevel()
  if (mfaError) {
    console.error('Cannot guard auth', mfaError)
    isLoading.value = false
    return
  }

  if (mfaData.currentLevel === 'aal1' && mfaData.nextLevel === 'aal2') {
    const { data: mfaFactors, error } = await capgo.auth.mfa.listFactors()
    if (error) {
      formErrors.value = [t('something-went-wrong-try-again-later')]
      console.error('Cannot get MFA factors', error)
      isLoading.value = false
      return
    }

    const mfaFactor = mfaFactors?.all.find(factor => factor.status === 'verified')

    const { data: challenge, error: errorChallenge } = await capgo.auth.mfa.challenge({ factorId: mfaFactor!.id })
    if (errorChallenge) {
      formErrors.value = [t('something-went-wrong-try-again-later')]
      console.error('Cannot challenge mfa', errorChallenge)
      isLoading.value = false
      return
    }

    mfaLoginFactor.value = mfaFactor!
    mfaChallengeId.value = challenge.id
    statusAuth.value = '2fa'
    isLoading.value = false
    await nextTick()
    if (mfaRegex.test(mfaCode.value))
      await handleMfaSubmit({ code: mfaCode.value })
  }
  else {
    await nextLogin()
  }
}

async function checkMagicLink() {
  const parsedUrl = new URL(route.fullPath, globalThis.location.origin)

  const hash = parsedUrl.hash
  const params = new URLSearchParams(hash.slice(1))
  const error = params.get('error_description')
  const message = params.get('message')
  const authType = params.get('type')

  if (message) {
    isLoading.value = false
    hideLoader()
    return setTimeout(() => {
      toast.success(message, {
        duration: 7000,
      })
    }, 400)
  }
  if (error) {
    isLoading.value = false
    hideLoader()
    return toast.error(error)
  }

  const logSession = await autoAuth(route)
  if (!logSession) {
    isLoading.value = false
    hideLoader()
    return
  }
  if (logSession.user && logSession?.user?.email && logSession?.user?.id) {
    if (authType === 'email_change') {
      const email = logSession.user.email
      const id = logSession.user.id
      await capgo
        .from('users')
        .upsert({
          id,
          email,
        }, { onConflict: 'id' })
        .select()
        .single()
    }
    await nextLogin()
  }
}

async function openScan() {
  router.push('/scan')
}

async function acceptQuerySession() {
  isLoading.value = true
  const res = await capgo.auth.setSession({
    access_token: querySessionAccessToken.value,
    refresh_token: querySessionRefreshToken.value,
  })
  if (res.error) {
    if (res.error.name === 'AuthSessionMissingError')
      console.warn('Cannot set auth', res.error)
    else
      console.error('Cannot set auth', res.error)
    isLoading.value = false
    return
  }

  hasQuerySession.value = false
  querySessionAccessToken.value = ''
  querySessionRefreshToken.value = ''
  nextLogin()
}

function getDocumentLandingUrl() {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  return nav?.name
}

async function handleQuerySessionHandoff(accessToken: string, refreshToken: string, parsedUrl: URL) {
  parsedUrl.searchParams.delete('access_token')
  parsedUrl.searchParams.delete('refresh_token')
  globalThis.history.replaceState({}, '', parsedUrl.toString())

  querySessionAccessToken.value = accessToken
  querySessionRefreshToken.value = refreshToken

  // Confirm only on a direct /login landing (shared/leaked session links).
  // Capgo marketing referrers and later in-app hops (invite → login) skip it.
  const skipConfirm = isCapgoDomainReferrer(document.referrer)
    || !isDirectLoginLanding(getDocumentLandingUrl())
  if (skipConfirm) {
    await acceptQuerySession()
    // setSession failed: tokens remain in memory — show confirm so user can retry
    if (querySessionAccessToken.value) {
      hasQuerySession.value = true
      hideLoader()
    }
    return
  }

  hasQuerySession.value = true
  isLoading.value = false
  hideLoader()
}

async function checkLogin() {
  try {
    if (profileUnavailable.value) {
      hideLoader()
      return
    }
    const parsedUrl = new URL(route.fullPath, globalThis.location.origin)
    const params = new URLSearchParams(parsedUrl.search)

    if (params.get('message') === 'sso_account_linked') {
      parsedUrl.searchParams.delete('message')
      globalThis.history.replaceState({}, '', parsedUrl.toString())
      toast.success(t('sso-account-linked'))
    }

    const accessToken = params.get('access_token')
    const refreshToken = params.get('refresh_token')

    if (accessToken && refreshToken) {
      await handleQuerySessionHandoff(accessToken, refreshToken, parsedUrl)
      return
    }

    isLoading.value = true
    const { data: claimsData } = await capgo.auth.getClaims()
    const hasUser = !!claimsData?.claims?.sub
    const { data: sessionData } = await capgo.auth.getSession()
    const session = sessionData?.session
    if (hasUser) {
      await checkAuthUser()
    }
    else if (!session && route.query.code && typeof route.query.code === 'string') {
      const { data, error } = await capgo.auth.exchangeCodeForSession(route.query.code)
      if (error || !data.session) {
        isLoading.value = false
        hideLoader()
        return
      }
      await nextLogin()
    }
    else if (!session && route.hash) {
      await checkMagicLink()
    }
    else {
      isLoading.value = false
      hideLoader()
    }
  }
  catch (error) {
    console.error('Login bootstrap failed', error)
    isLoading.value = false
    hideLoader()
  }
  finally {
    isCheckingSavedSession.value = false
  }
}

function declineQuerySession() {
  hasQuerySession.value = false
  querySessionAccessToken.value = ''
  querySessionRefreshToken.value = ''
  isLoading.value = false
  hideLoader()
}

// A new step (password revealed, 2FA asked) starts with untouched fields: only show its
// errors after the user tries to submit that step.
watch([passwordPathReady, statusAuth], () => {
  submitted.value = false
})

function onLoginSubmit() {
  submitted.value = true
  formErrors.value = []
  if (emailErrors.value.length || passwordErrors.value.length || mfaErrors.value.length)
    return
  return handleLoginSubmit({ email: emailForLogin.value, password: loginPassword.value, code: mfaCode.value })
}

async function goback() {
  const { error } = await capgo.auth.signOut()

  if (error) {
    toast.error(t('cannot-sign-off'))
    console.error('cannot log off', error)
    return
  }

  mfaChallengeId.value = ''
  mfaLoginFactor.value = null
  mfaCode.value = ''
  statusAuth.value = 'login'
  await nextTick()
  focusLoginEmailInput()
}
onMounted(checkLogin)
</script>

<template>
  <section
    class="relative flex h-dvh min-h-dvh w-full overflow-y-auto bg-[linear-gradient(180deg,rgba(248,250,252,0.98)_0%,rgba(238,244,255,0.9)_55%,rgba(248,250,252,0.98)_100%)] dark:bg-[linear-gradient(180deg,rgba(15,23,42,0.98)_0%,rgba(20,29,53,0.96)_52%,rgba(15,23,42,0.98)_100%)]"
  >
    <div class="pointer-events-none absolute inset-0 hidden overflow-hidden lg:block" aria-hidden="true">
      <div class="absolute top-[10%] -left-32 h-[22rem] w-[22rem] rounded-full bg-[rgba(17,158,255,0.22)] opacity-55 blur-[52px]" />
      <div class="absolute right-[-7rem] bottom-[8%] h-[18rem] w-[18rem] rounded-full bg-[rgba(104,118,225,0.18)] opacity-55 blur-[52px]" />
      <div
        class="absolute inset-0 opacity-40 [background-image:linear-gradient(rgba(148,163,184,0.12)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,0.12)_1px,transparent_1px)] [background-size:3rem_3rem] [mask-image:radial-gradient(circle_at_center,black_40%,transparent_82%)]"
      />
    </div>

    <div class="relative mx-auto grid w-full max-w-7xl gap-6 px-4 py-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-8 lg:min-h-dvh lg:grid-cols-[minmax(0,1.08fr)_minmax(24rem,30rem)] lg:items-center lg:gap-8 lg:px-8 lg:py-10">
      <section class="hidden lg:block">
        <div class="max-w-2xl">
          <div class="inline-flex flex-wrap gap-2">
            <span
              v-for="chip in loginHeroChips"
              :key="chip"
              class="rounded-full border border-white/60 bg-white/70 px-3 py-1 text-xs font-medium tracking-[0.18em] text-slate-600 uppercase shadow-sm backdrop-blur dark:border-slate-700/70 dark:bg-slate-900/60 dark:text-slate-200"
            >
              {{ chip }}
            </span>
          </div>

          <div class="mt-8 space-y-5">
            <div class="inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-slate-200/70 bg-white/80 shadow-lg shadow-slate-900/5 backdrop-blur dark:border-slate-700/80 dark:bg-slate-900/70">
              <img src="/capgo.webp" alt="Capgo logo" class="h-8 w-8 rounded-sm invert dark:invert-0">
            </div>
            <div>
              <p class="text-xs font-semibold tracking-[0.26em] text-slate-500 uppercase dark:text-slate-300">
                {{ t('login-console-kicker') }}
              </p>
              <h1 class="mt-4 text-4xl font-semibold leading-tight text-balance text-slate-950 dark:text-white xl:text-5xl">
                {{ t('login-console-title') }}
              </h1>
              <p class="mt-5 max-w-xl text-base leading-7 text-slate-600 dark:text-slate-300 xl:text-lg">
                {{ t('login-console-description') }}
              </p>
            </div>
          </div>

          <div class="mt-10 grid gap-4 sm:grid-cols-3">
            <article
              v-for="highlight in loginHeroHighlights"
              :key="highlight.title"
              class="rounded-3xl border border-white/70 bg-white/78 p-5 shadow-[0_20px_50px_-30px_rgba(15,23,42,0.45)] backdrop-blur dark:border-slate-700/70 dark:bg-slate-900/72"
            >
              <span class="mb-4 inline-flex h-9 w-9 items-center justify-center rounded-lg bg-azure-500/10 text-blue-700 ring-1 ring-azure-500/20 dark:text-azure-400" aria-hidden="true">
                <component :is="highlight.icon" class="h-5 w-5" />
              </span>
              <h2 class="text-base font-semibold text-slate-900 dark:text-white">
                {{ highlight.title }}
              </h2>
              <p class="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
                {{ highlight.description }}
              </p>
            </article>
          </div>
        </div>
      </section>

      <div class="relative mx-auto flex w-full max-w-[calc(100vw-2rem)] flex-col sm:max-w-lg lg:block lg:max-w-none">
        <div class="mb-5 flex items-center gap-3 lg:hidden">
          <span class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-slate-200/80 bg-white/80 shadow-sm dark:border-slate-700 dark:bg-slate-900/70">
            <img src="/capgo.webp" alt="Capgo logo" class="h-7 w-7 rounded-sm invert dark:invert-0">
          </span>
          <div class="min-w-0">
            <p class="text-[0.7rem] font-semibold tracking-[0.18em] text-slate-500 uppercase dark:text-slate-300">
              {{ t('login-console-kicker') }}
            </p>
            <CapgoWordtype class="mt-1.5 h-3.5 w-auto text-slate-600 dark:text-slate-300" />
          </div>
        </div>

        <div :class="authCardShellClass">
          <div :class="authCardHeaderClass">
            <div>
              <p class="text-[0.72rem] font-bold tracking-[0.22em] text-slate-500 uppercase dark:text-slate-400">
                {{ t('login-auth-kicker') }}
              </p>
              <h2 class="mt-2 text-2xl font-semibold leading-tight text-slate-950 dark:text-white sm:mt-3">
                {{ t('login-to-your-account') }}
              </h2>
              <p class="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-300">
                {{ t('login-auth-description') }}
              </p>
            </div>
            <span class="self-start shrink-0 rounded-full border border-slate-300/90 bg-white/90 px-3 py-1.5 text-[0.72rem] font-semibold text-slate-600 dark:border-slate-600/90 dark:bg-slate-800/90 dark:text-slate-200 sm:bg-slate-50/95 sm:px-3.5 sm:py-2 sm:text-[0.78rem]">
              {{ version }}
            </span>
          </div>

          <div class="relative mt-5 sm:mt-6">
            <div v-if="showSigningIn && !profileUnavailable" role="status" aria-live="polite" class="flex min-h-40 flex-col items-center justify-center gap-3 text-sm text-slate-600 dark:text-slate-300" data-test="login-signing-in">
              <Spinner size="w-8 h-8" />
              {{ t('login-signing-in') }}
            </div>
            <div v-else-if="profileUnavailable" class="space-y-4" data-test="account-load-recovery">
              <p role="alert" class="text-sm leading-6 text-slate-600 dark:text-slate-300">
                {{ t('account-load-failed') }}
              </p>
              <button type="button" :class="authPrimaryButtonClass" :disabled="isLoading" data-test="account-load-retry" @click="nextLogin">
                {{ t('retry') }}
              </button>
              <button type="button" :class="authSecondaryButtonClass" :disabled="isLoading" data-test="account-load-logout" @click="logoutFromProfileRecovery">
                {{ t('logout') }}
              </button>
            </div>
            <div v-else-if="hasQuerySession" :class="authStepCardClass">
              <div class="space-y-4 text-slate-500 dark:text-slate-300" :class="authCardBodyClass">
                <p class="text-sm">
                  {{ t('login-query-session-prompt') }}
                </p>
                <button
                  type="button" data-test="accept-query-session" :disabled="isLoading" :aria-busy="isLoading ? 'true' : 'false'"
                  :class="authPrimaryButtonClass"
                  @click="acceptQuerySession"
                >
                  <svg
                    v-if="isLoading" class="inline-block mr-3 -ml-1 w-5 h-5 text-white align-middle animate-spin"
                    xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" data-test="loading" aria-hidden="true"
                  >
                    <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                    <path
                      class="opacity-75" fill="currentColor"
                      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                    />
                  </svg>
                  {{ t('continue') }}
                </button>
                <button
                  type="button" :disabled="isLoading"
                  :class="authSecondaryButtonClass"
                  @click="declineQuerySession"
                >
                  {{ t('cancel') }}
                </button>
              </div>
            </div>

            <div v-else :class="authStepCardClass">
              <div class="text-slate-500 dark:text-slate-300" :class="authCardBodyClass">
                <form id="login-account" novalidate autocapitalize="off" data-test="login-form" @submit.prevent="onLoginSubmit">
                  <div class="space-y-5">
                    <div v-show="isLoginStep" class="space-y-5">
                      <FormField
                        id="login-email"
                        v-model="emailForLogin"
                        type="email"
                        name="email"
                        enterkeyhint="next"
                        :placeholder="t('email')"
                        :prefix-icon="IconEmail"
                        inputmode="email"
                        :label="t('email')"
                        autocomplete="username"
                        :errors="emailErrors"
                        :submitted="submitted"
                        data-test="email"
                      />

                      <p v-if="hasSso" class="text-sm text-slate-600 dark:text-slate-300">
                        {{ enforceSso ? t('sso-required') : t('sso-detected') }}
                      </p>

                      <div v-if="hasSso">
                        <button
                          type="button"
                          data-test="sso-login"
                          :disabled="isLoading || shouldBlockForCaptchaComputed || isCheckingSavedSession"
                          :aria-busy="isLoading ? 'true' : 'false'"
                          :class="authPrimaryButtonClass"
                          @click="handleSsoLogin"
                        >
                          <svg
                            v-if="isLoading" class="inline-block mr-3 -ml-1 w-5 h-5 text-white align-middle animate-spin"
                            xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" data-test="loading" aria-hidden="true"
                          >
                            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                            <path
                              class="opacity-75" fill="currentColor"
                              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                            />
                          </svg>
                          {{ t('continue-with-sso') }}
                        </button>
                      </div>

                      <!--
                        Keep password in the form from first paint so password managers can fill
                        it with the email. Reveal it after the domain is known not to enforce SSO.
                      -->
                      <div
                        :style="passwordPathReady ? undefined : autofillPreserveHiddenStyle"
                        :data-password-ready="passwordPathReady ? 'true' : 'false'"
                      >
                        <FormField
                          id="passwordInput"
                          v-model="loginPassword"
                          type="password"
                          :placeholder="t('password')"
                          name="password"
                          :label="t('password')"
                          :prefix-icon="IconPassword"
                          :errors="passwordErrors"
                          :submitted="submitted"
                          enterkeyhint="send"
                          autocomplete="current-password"
                          data-test="password"
                        />
                      </div>

                      <p
                        v-if="showCaptchaVerifying"
                        role="status"
                        class="text-sm text-slate-600 dark:text-slate-300"
                        data-test="login-captcha-verifying"
                      >
                        {{ t('login-captcha-verifying') }}
                      </p>

                      <div v-if="!!captchaKey && !useCaptchaFallback()">
                        <VueTurnstile
                          :ref="(el) => { loginCaptcha.captchaComponent.value = el as typeof loginCaptcha.captchaComponent.value }"
                          v-model="turnstileToken"
                          size="flexible"
                          :site-key="captchaKey"
                          @error="handleCaptchaUnavailable('Turnstile error', $event)"
                          @unsupported="handleCaptchaUnavailable('Turnstile unsupported')"
                        />
                      </div>

                      <div
                        v-else-if="useCaptchaFallback()"
                        class="space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/90 p-4 text-sm text-slate-600 dark:border-slate-600/80 dark:bg-slate-900/60 dark:text-slate-300"
                        data-test="login-captcha-fallback"
                      >
                        <p>{{ t('login-captcha-fallback-message') }}</p>
                        <p v-if="magicLinkSent" role="status">
                          {{ t('login-magic-link-sent') }}
                        </p>
                        <button
                          type="button"
                          data-test="login-magic-link"
                          :class="authSecondaryButtonClass"
                          :disabled="magicLinkSending || !emailForLogin.trim()"
                          :aria-busy="magicLinkSending ? 'true' : 'false'"
                          @click="sendMagicLinkFallback"
                        >
                          {{ magicLinkSending ? t('login-captcha-verifying') : t('login-send-magic-link') }}
                        </button>
                      </div>
                    </div>

                    <!--
                      Keep the OTP field mounted (not display:none) so Apple Passwords can fill
                      a TOTP during the same prompt. Reveal it only when MFA is required.
                    -->
                    <div :style="statusAuth === '2fa' ? undefined : autofillPreserveHiddenStyle">
                      <FormField
                        v-model="mfaCode"
                        type="text"
                        name="code"
                        :disabled="isLoading && statusAuth === '2fa'"
                        :prefix-icon="IconMfa"
                        inputmode="numeric"
                        :label="t('2fa-code')"
                        placeholder="xxx xxx"
                        autocomplete="one-time-code"
                        :errors="mfaErrors"
                        :submitted="submitted"
                        :validation-visibility="statusAuth === '2fa' ? 'live' : 'blur'"
                        data-test="2fa-code"
                      />
                    </div>

                    <ul v-if="formErrors.length" role="alert" data-test="form-error" class="mb-1.5">
                      <li v-for="error in formErrors" :key="error" class="text-xs text-red-600 dark:text-red-400">
                        {{ error }}
                      </li>
                    </ul>

                    <div v-show="loginActionVisibility.login" class="space-y-3">
                      <div class="inline-flex justify-center items-center w-full">
                        <button
                          type="submit"
                          data-test="submit"
                          :disabled="statusAuth === '2fa' || isLoading || shouldBlockForCaptchaComputed || isCheckingSavedSession || useCaptchaFallback()"
                          :aria-busy="isLoading ? 'true' : 'false'"
                          :class="authPrimaryButtonClass"
                        >
                          <svg
                            v-if="isLoading" class="inline-block mr-3 -ml-1 w-5 h-5 text-white align-middle animate-spin"
                            xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" data-test="loading" aria-hidden="true"
                          >
                            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                            <path
                              class="opacity-75" fill="currentColor"
                              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                            />
                          </svg>
                          {{ t('log-in') }}
                        </button>
                      </div>

                      <div v-if="!enforceSso && !useCaptchaFallback()" class="space-y-2">
                        <div class="flex items-center gap-3 text-xs text-slate-400 dark:text-slate-500">
                          <span class="h-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
                          <span>{{ t('login-or') }}</span>
                          <span class="h-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
                        </div>
                        <button
                          type="button"
                          data-test="login-magic-link-direct"
                          :class="authSecondaryButtonClass"
                          :disabled="magicLinkSending || isLoading || shouldBlockForCaptchaComputed || isCheckingSavedSession || !emailForLogin.trim()"
                          :aria-busy="magicLinkSending ? 'true' : 'false'"
                          @click="sendMagicLink"
                        >
                          {{ magicLinkSending ? t('login-captcha-verifying') : t('login-send-magic-link') }}
                        </button>
                        <output v-if="magicLinkSent" data-test="login-magic-link-sent" class="block text-center text-xs text-emerald-600 dark:text-emerald-400">
                          {{ t('login-magic-link-sent') }}
                        </output>
                      </div>
                    </div>

                    <div v-if="isLoginStep && !enforceSso" class="space-y-3">
                      <div v-if="!loginActionVisibility.login" class="flex items-center gap-3 text-xs text-slate-400 dark:text-slate-500">
                        <span class="h-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
                        <span>{{ t('login-or') }}</span>
                        <span class="h-px flex-1 bg-slate-200 dark:bg-slate-700" aria-hidden="true" />
                      </div>
                      <button
                        type="button"
                        data-test="login-github"
                        :disabled="isLoading || isCheckingSavedSession"
                        :class="authSecondaryButtonClass"
                        class="gap-2"
                        @click="handleGitHubLogin"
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

                    <div v-show="loginActionVisibility.verify">
                      <div class="inline-flex justify-center items-center w-full">
                        <button
                          type="submit"
                          data-test="verify"
                          :disabled="statusAuth !== '2fa' || isLoading"
                          :aria-busy="isLoading ? 'true' : 'false'"
                          :class="authPrimaryButtonClass"
                        >
                          <svg
                            v-if="isLoading" class="inline-block mr-3 -ml-1 w-5 h-5 text-white align-middle animate-spin"
                            xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" data-test="loading" aria-hidden="true"
                          >
                            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
                            <path
                              class="opacity-75" fill="currentColor"
                              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                            />
                          </svg>
                          {{ t('verify') }}
                        </button>
                      </div>
                    </div>

                    <div v-show="isLoginStep" :class="authPanelClass">
                      <span class="text-slate-500 dark:text-slate-400">
                        {{ t('dont-have-an-account') }}
                      </span>
                      <a
                        v-if="!isMobile"
                        :href="registerUrl"
                        data-test="register"
                        :class="authInlineLinkClass"
                      >
                        {{ t('create-a-free-account') }}
                      </a>
                      <button
                        v-show="passwordPathReady"
                        type="button"
                        data-test="forgot-password"
                        :class="authInlineLinkClass"
                        @click="goToForgotPassword"
                      >
                        {{ t('forgot-password') }}
                      </button>
                    </div>

                    <div v-show="statusAuth === '2fa'" :class="authPanelClass">
                      <button type="button" class="appearance-none" :class="authInlineLinkClass" @click="goback">
                        {{ t('go-back') }}
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            </div>

            <!-- Footer (visible on the login step) -->
            <section v-if="statusAuth !== '2fa'" class="flex flex-col items-center mt-6">
              <div class="mx-auto">
                <LangSelector />
              </div>
              <button type="button" class="mt-3" :class="authGhostButtonClass" @click="openSupport">
                {{ t("support") }}
              </button>
              <button v-if="isMobile" type="button" class="mt-3 inline-flex items-center gap-2" :class="authGhostButtonClass" @click="openScan">
                <IconScanQrCode class="h-4 w-4" aria-hidden="true" />
                {{ t("test-bundle") }}
              </button>
            </section>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<route lang="yaml">
meta:
  layout: naked
</route>
