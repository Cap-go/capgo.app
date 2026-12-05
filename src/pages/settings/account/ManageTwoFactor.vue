<script setup lang="ts">
import dayjs from 'dayjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import VueTurnstile from '~/components/VueTurnstile.vue'
import { useConsole } from '~/services/console'
import { formatLocalDate } from '~/services/date'
import {
  getEmailOtpSendErrorMessage,
  parseEmailOtpSendError,
  sendEmailOtpVerification,
  verifyEmailOtp,
} from '~/services/emailOtp'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { safeResetTurnstile } from '~/utils/turnstile'

const { t } = useI18n()
const capgo = useConsole()
const main = useMainStore()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const route = useRoute()
const router = useRouter()

displayStore.NavTitle = t('manage-2fa')

const isLoading = ref(true)
const loadError = ref(false)
const isDisabling = ref(false)
const mfaEnabled = ref(false)
const mfaFactorId = ref('')
const mfaSetupDate = ref<string | null>(null)
const otpAlreadyVerified = ref(false)

// Stepper state
const currentStep = ref(1)
const totalSteps = 5

// Step 1: CAPTCHA
const captchaKey = ref(getRuntimeConfig().captchaKey)
const captchaToken = ref('')
const savedCaptchaToken = ref('')
const captchaRef = ref<InstanceType<typeof VueTurnstile> | null>(null)

// Step 2 & 3: Email OTP
const otpEmail = computed(() => main.auth?.email ?? main.user?.email ?? '')
const otpSending = ref(false)
const otpSendError = ref('')
const otpSendCooldownSeconds = ref(0)
const otpVerificationCode = ref('')
const otpVerificationLoading = ref(false)
let otpSendCooldownTimer: ReturnType<typeof setInterval> | null = null

const otpSendDisabled = computed(() => otpSending.value || otpSendCooldownSeconds.value > 0)

// Step 4 & 5: TOTP
const mfaQRCode = ref('')
const enrolledFactorId = ref('')
const mfaVerificationCode = ref('')
const mfaVerifying = ref(false)

const stepLabels = computed(() => [
  t('2fa-step-captcha'),
  t('2fa-step-send-code'),
  t('2fa-step-enter-code'),
  t('2fa-step-scan-qr'),
  t('2fa-step-verify-totp'),
])

const setupDateLabel = computed(() => {
  if (!mfaSetupDate.value)
    return ''
  return formatLocalDate(mfaSetupDate.value)
})

watch(captchaToken, (token) => {
  if (token && currentStep.value === 1) {
    savedCaptchaToken.value = token
    otpSendError.value = ''
    currentStep.value = 2
  }
})

function clearOtpSendCooldownTimer() {
  if (otpSendCooldownTimer) {
    clearInterval(otpSendCooldownTimer)
    otpSendCooldownTimer = null
  }
}

function resetCaptchaWidget() {
  captchaToken.value = ''
  savedCaptchaToken.value = ''
  safeResetTurnstile(captchaRef.value)
}

function startOtpSendCooldown(seconds: number) {
  clearOtpSendCooldownTimer()
  otpSendCooldownSeconds.value = seconds
  otpSendCooldownTimer = setInterval(() => {
    if (otpSendCooldownSeconds.value <= 1) {
      otpSendCooldownSeconds.value = 0
      clearOtpSendCooldownTimer()
      if (currentStep.value === 2) {
        resetCaptchaWidget()
        currentStep.value = 1
      }
    }
    else {
      otpSendCooldownSeconds.value -= 1
    }
  }, 1000)
}

async function sendOtpVerification() {
  if (!otpEmail.value || otpSending.value || otpSendCooldownSeconds.value > 0)
    return

  if (captchaKey.value && !savedCaptchaToken.value) {
    const message = t('captcha-required')
    otpSendError.value = message
    toast.error(message)
    resetCaptchaWidget()
    currentStep.value = 1
    return
  }

  otpSending.value = true
  otpSendError.value = ''
  try {
    const { error } = await sendEmailOtpVerification(
      capgo,
      otpEmail.value,
      savedCaptchaToken.value || undefined,
      'setup_2fa',
    )
    resetCaptchaWidget()

    if (error) {
      const parsed = parseEmailOtpSendError(error)
      const message = parsed
        ? getEmailOtpSendErrorMessage(parsed, t)
        : t('email-otp-send-failed')
      otpSendError.value = message
      toast.error(message)
      console.error('Cannot send email OTP', error)

      if (parsed?.kind === 'rate_limit') {
        startOtpSendCooldown(parsed.waitSeconds ?? 60)
        return
      }

      currentStep.value = 1
      return
    }

    otpVerificationCode.value = ''
    toast.success(t('email-otp-sent'))
    currentStep.value = 3
  }
  catch (error) {
    resetCaptchaWidget()
    const message = t('email-otp-send-failed')
    otpSendError.value = message
    toast.error(message)
    console.error('Cannot send email OTP', error)
    currentStep.value = 1
  }
  finally {
    otpSending.value = false
  }
}

async function verifyOtpForMfa() {
  if (!otpEmail.value || !main.auth?.id)
    return

  const token = otpVerificationCode.value.replaceAll(' ', '')
  if (!token) {
    toast.error(t('email-otp-code-required'))
    return
  }
  if (otpVerificationLoading.value)
    return

  otpVerificationLoading.value = true
  try {
    const { data, error: verifyError } = await verifyEmailOtp(capgo, token)

    if (verifyError || !data?.verified_at) {
      toast.error(t('verification-failed'))
      console.error('Cannot verify email OTP', verifyError)
      return
    }

    toast.success(t('email-otp-verified'))
    await enrollTotp()
  }
  catch (error) {
    toast.error(t('verification-failed'))
    console.error('Cannot verify email OTP', error)
  }
  finally {
    otpVerificationLoading.value = false
  }
}

async function enrollTotp() {
  const { data, error } = await capgo.auth.mfa.enroll({ factorType: 'totp' })
  if (error) {
    toast.error(t('mfa-fail'))
    console.error(error)
    return
  }

  mfaQRCode.value = data.totp.qr_code
  enrolledFactorId.value = data.id
  currentStep.value = 4
}

function proceedToVerify() {
  currentStep.value = 5
}

async function verifyAndEnable() {
  if (mfaVerifying.value)
    return

  const code = mfaVerificationCode.value.replaceAll(' ', '').trim()
  if (!code) {
    toast.error(t('email-otp-code-required'))
    return
  }

  mfaVerifying.value = true
  try {
    const { data: challenge, error: challengeError } = await capgo.auth.mfa.challenge({
      factorId: enrolledFactorId.value,
    })

    if (challengeError) {
      toast.error(t('mfa-fail'))
      console.error('Cannot create MFA challenge', challengeError)
      return
    }

    const { error: verifyError } = await capgo.auth.mfa.verify({
      factorId: enrolledFactorId.value,
      challengeId: challenge.id,
      code,
    })

    if (verifyError) {
      toast.error(t('mfa-invalid-code'))
      return
    }

    toast.success(t('mfa-enabled'))
    mfaEnabled.value = true
    mfaFactorId.value = enrolledFactorId.value
    mfaSetupDate.value = new Date().toISOString()
    resetWizard()
  }
  catch (error) {
    toast.error(t('mfa-fail'))
    console.error('Cannot verify MFA factor', error)
  }
  finally {
    mfaVerifying.value = false
  }
}

async function disableMfa() {
  if (isDisabling.value)
    return

  dialogStore.openDialog({
    title: t('alert-2fa-disable'),
    description: t('alert-disable-2fa-confirm'),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      { text: t('disable'), role: 'danger', id: 'confirm-button' },
    ],
  })
  const canceled = await dialogStore.onDialogDismiss()
  if (canceled)
    return

  const factorId = mfaFactorId.value
  if (!factorId) {
    toast.error(t('mfa-fail'))
    console.error('Factor id = null')
    return
  }

  isDisabling.value = true
  try {
    const { error: unregisterError } = await capgo.auth.mfa.unenroll({ factorId })
    if (unregisterError) {
      toast.error(t('mfa-fail'))
      console.error('Cannot unregister MFA', unregisterError)
      return
    }

    mfaFactorId.value = ''
    mfaEnabled.value = false
    mfaSetupDate.value = null
    toast.success(t('2fa-disabled'))
  }
  catch (error) {
    toast.error(t('mfa-fail'))
    console.error('Cannot unregister MFA', error)
  }
  finally {
    isDisabling.value = false
  }
}

function restartFromCaptcha() {
  clearOtpSendCooldownTimer()
  otpSendCooldownSeconds.value = 0
  otpSendError.value = ''
  resetCaptchaWidget()
  otpVerificationCode.value = ''
  currentStep.value = 1
}

function resetWizard() {
  clearOtpSendCooldownTimer()
  otpSendCooldownSeconds.value = 0
  otpSendError.value = ''
  currentStep.value = 1
  resetCaptchaWidget()
  otpVerificationCode.value = ''
  mfaQRCode.value = ''
  enrolledFactorId.value = ''
  mfaVerificationCode.value = ''
}

async function cleanupUnverifiedFactors(factors: { id: string, status: string }[]) {
  const unverified = factors.filter(f => f.status === 'unverified')
  if (unverified.length > 0) {
    await Promise.all(unverified.map(f => capgo.auth.mfa.unenroll({ factorId: f.id })))
  }
}

async function loadOtpVerificationStatus() {
  if (!main.auth?.id)
    return false
  const { data, error } = await capgo
    .from('user_security')
    .select('email_otp_verified_at')
    .eq('user_id', main.auth.id)
    .maybeSingle()

  if (error || !data?.email_otp_verified_at)
    return false

  const verifiedUntil = dayjs(data.email_otp_verified_at).add(1, 'hour')
  return dayjs().isBefore(verifiedUntil)
}

async function loadMfaStatus() {
  isLoading.value = true
  loadError.value = false
  let shouldEnrollTotp = false
  try {
    const [{ data: mfaFactors, error }, otpValid] = await Promise.all([
      capgo.auth.mfa.listFactors(),
      loadOtpVerificationStatus().catch(() => false),
    ])

    if (error || !mfaFactors) {
      console.error('Cannot get MFA factors', error)
      loadError.value = true
      return
    }

    await cleanupUnverifiedFactors(mfaFactors.all).catch((cleanupError) => {
      console.error('Cannot clean up unverified MFA factors', cleanupError)
    })

    const verifiedFactor = mfaFactors.all.find(f => f.status === 'verified')
    mfaEnabled.value = !!verifiedFactor

    if (verifiedFactor) {
      mfaFactorId.value = verifiedFactor.id
      mfaSetupDate.value = verifiedFactor.created_at ?? verifiedFactor.updated_at ?? null
    }

    if (!mfaEnabled.value && otpValid) {
      otpAlreadyVerified.value = true
      shouldEnrollTotp = true
    }

    if (route.query.setup2fa === 'true' && !mfaEnabled.value) {
      await router.replace({ query: {} })
      await nextTick()
    }
  }
  catch (error) {
    console.error('Cannot load MFA status', error)
    loadError.value = true
  }
  finally {
    isLoading.value = false
  }

  if (shouldEnrollTotp)
    await enrollTotp()
}

onMounted(loadMfaStatus)

onBeforeUnmount(async () => {
  clearOtpSendCooldownTimer()
  if (enrolledFactorId.value && !mfaEnabled.value) {
    await capgo.auth.mfa.unenroll({ factorId: enrolledFactorId.value })
  }
})
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 overflow-hidden overflow-y-auto bg-white border shadow-sm md:pb-0 max-h-fit grow md:rounded-xl dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
      <div class="p-6 space-y-6">
        <h2 class="mb-5 text-2xl font-bold dark:text-white text-slate-800">
          {{ t('manage-2fa') }}
        </h2>

        <!-- Loading -->
        <div v-if="isLoading" class="flex items-center justify-center py-12">
          <Spinner size="w-10 h-10" color="fill-blue-500 text-gray-200 dark:text-gray-600" />
        </div>

        <!-- Load Error View -->
        <div v-else-if="loadError" role="alert" class="flex flex-col items-center py-8 space-y-4 text-center">
          <p class="text-sm text-rose-700 dark:text-rose-300">
            {{ t('mfa-fail') }}
          </p>
          <button
            type="button"
            class="d-btn d-btn-primary d-btn-sm"
            @click="loadMfaStatus"
          >
            {{ t('retry') }}
          </button>
        </div>

        <!-- 2FA Enabled View -->
        <div v-else-if="mfaEnabled" class="flex flex-col items-center py-8 space-y-6">
          <div class="flex items-center justify-center w-20 h-20 rounded-full bg-emerald-100 dark:bg-emerald-900/30">
            <svg class="w-10 h-10 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor">
              <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" />
            </svg>
          </div>

          <div class="text-center space-y-2">
            <h3 class="text-xl font-semibold dark:text-white text-slate-800">
              {{ t('2fa-is-enabled') }}
            </h3>
            <p class="text-sm text-slate-500 dark:text-slate-400">
              {{ t('2fa-is-enabled-description') }}
            </p>
            <p v-if="setupDateLabel" class="text-sm text-slate-500 dark:text-slate-400">
              {{ t('2fa-setup-date', { date: setupDateLabel }) }}
            </p>
          </div>

          <button
            type="button"
            class="d-btn d-btn-outline d-btn-error d-btn-sm"
            :disabled="isDisabling"
            :aria-busy="isDisabling ? 'true' : 'false'"
            @click="disableMfa"
          >
            <Spinner v-if="isDisabling" size="w-4 h-4" class="mr-2" color="fill-current text-rose-300" />
            {{ t('disable') }}
          </button>
        </div>

        <!-- 2FA Not Enabled View -->
        <div v-else class="space-y-8">
          <!-- Status icon + heading -->
          <div class="flex flex-col items-center space-y-3">
            <div class="flex items-center justify-center w-20 h-20 rounded-full bg-orange-100 dark:bg-orange-900/30">
              <svg class="w-10 h-10 text-orange-600 dark:text-orange-400" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </div>
            <div class="text-center space-y-1">
              <h3 class="text-xl font-semibold dark:text-white text-slate-800">
                {{ t('2fa-is-not-enabled') }}
              </h3>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('2fa-is-not-enabled-description') }}
              </p>
            </div>
          </div>

          <!-- Stepper indicator -->
          <nav class="flex items-center justify-center">
            <ol class="flex items-center space-x-2 sm:space-x-4">
              <li v-for="step in totalSteps" :key="step" class="flex items-center">
                <div class="flex items-center">
                  <!-- Completed step -->
                  <div
                    v-if="step < currentStep"
                    class="flex items-center justify-center w-8 h-8 rounded-full bg-blue-500 text-white shrink-0"
                  >
                    <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke-width="3" stroke="currentColor">
                      <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                  </div>
                  <!-- Current step -->
                  <div
                    v-else-if="step === currentStep"
                    class="flex items-center justify-center w-8 h-8 rounded-full border-2 border-blue-500 text-blue-600 dark:text-blue-400 font-semibold text-sm shrink-0"
                  >
                    {{ step }}
                  </div>
                  <!-- Future step -->
                  <div
                    v-else
                    class="flex items-center justify-center w-8 h-8 rounded-full border-2 border-slate-300 dark:border-slate-600 text-slate-400 dark:text-slate-500 text-sm shrink-0"
                  >
                    {{ step }}
                  </div>

                  <span
                    class="ml-2 text-xs font-medium hidden sm:block"
                    :class="{
                      'text-blue-600 dark:text-blue-400': step === currentStep,
                      'text-slate-800 dark:text-white': step < currentStep,
                      'text-slate-400 dark:text-slate-500': step > currentStep,
                    }"
                  >
                    {{ stepLabels[step - 1] }}
                  </span>
                </div>
                <!-- Connector line -->
                <div
                  v-if="step < totalSteps"
                  class="w-6 sm:w-10 h-0.5 mx-1"
                  :class="step < currentStep ? 'bg-blue-500' : 'bg-slate-300 dark:bg-slate-600'"
                />
              </li>
            </ol>
          </nav>

          <!-- Step content -->
          <div class="max-w-lg mx-auto">
            <!-- Step 1: CAPTCHA -->
            <div v-if="currentStep === 1" class="space-y-4">
              <h4 class="text-lg font-medium dark:text-white text-slate-800">
                {{ t('2fa-step-captcha') }}
              </h4>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('captcha') }}
              </p>
              <div v-if="captchaKey">
                <VueTurnstile
                  ref="captchaRef"
                  v-model="captchaToken"
                  size="flexible"
                  :site-key="captchaKey"
                />
              </div>
              <div v-else>
                <!-- No captcha configured, skip step -->
                <button
                  type="button"
                  class="d-btn d-btn-primary d-btn-sm"
                  @click="currentStep = 2"
                >
                  {{ t('next') }}
                </button>
              </div>
            </div>

            <!-- Step 2: Send verification code -->
            <div v-if="currentStep === 2" class="space-y-4">
              <h4 class="text-lg font-medium dark:text-white text-slate-800">
                {{ t('2fa-step-send-code') }}
              </h4>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('email-otp-2fa-description') }}
              </p>
              <div class="p-3 rounded-lg bg-slate-50 dark:bg-slate-700/50">
                <p class="text-sm font-medium dark:text-white text-slate-800">
                  {{ otpEmail }}
                </p>
              </div>
              <p
                v-if="otpSendError"
                class="text-sm text-red-600 dark:text-red-400"
                role="alert"
              >
                {{ otpSendError }}
              </p>
              <p
                v-if="otpSendCooldownSeconds > 0"
                class="text-sm text-amber-700 dark:text-amber-300"
                role="status"
              >
                {{ t('email-otp-rate-limit-countdown', { seconds: otpSendCooldownSeconds }) }}
              </p>
              <button
                type="button"
                class="d-btn d-btn-primary d-btn-sm"
                :class="{ 'opacity-50 cursor-not-allowed': otpSendDisabled }"
                :disabled="otpSendDisabled"
                @click="sendOtpVerification"
              >
                <Spinner v-if="otpSending" size="w-4 h-4" class="mr-2" color="fill-white text-blue-300" />
                {{
                  otpSendCooldownSeconds > 0
                    ? t('email-otp-send-wait', { seconds: otpSendCooldownSeconds })
                    : t('email-otp-send-code')
                }}
              </button>
            </div>

            <!-- Step 3: Enter verification code -->
            <div v-if="currentStep === 3" class="space-y-4">
              <h4 class="text-lg font-medium dark:text-white text-slate-800">
                {{ t('2fa-step-enter-code') }}
              </h4>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('email-otp-sent') }}
              </p>
              <label for="mfa-otp-verification-code" class="sr-only">{{ t('verification-code') }}</label>
              <input
                id="mfa-otp-verification-code"
                v-model="otpVerificationCode"
                type="text"
                inputmode="numeric"
                :placeholder="t('verification-code')"
                :aria-label="t('verification-code')"
                class="d-input w-full"
                autocomplete="one-time-code"
                @keydown.enter.prevent="verifyOtpForMfa"
              >
              <div class="flex gap-2">
                <button
                  type="button"
                  class="d-btn d-btn-primary d-btn-sm"
                  :class="{ 'opacity-50 cursor-not-allowed': otpVerificationLoading || !otpVerificationCode.trim() }"
                  :disabled="otpVerificationLoading || !otpVerificationCode.trim()"
                  @click="verifyOtpForMfa"
                >
                  <Spinner v-if="otpVerificationLoading" size="w-4 h-4" class="mr-2" color="fill-white text-blue-300" />
                  {{ t('verify') }}
                </button>
                <button
                  type="button"
                  class="d-btn d-btn-outline d-btn-sm"
                  @click="restartFromCaptcha"
                >
                  {{ t('resend') }}
                </button>
              </div>
            </div>

            <!-- Step 4: Scan QR code -->
            <div v-if="currentStep === 4" class="space-y-4">
              <h4 class="text-lg font-medium dark:text-white text-slate-800">
                {{ t('2fa-step-scan-qr') }}
              </h4>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('mfa-enable-instruction') }}
              </p>
              <div v-if="mfaQRCode" class="flex justify-center p-4 rounded-lg bg-white dark:bg-slate-700/50">
                <img
                  :src="mfaQRCode"
                  alt="QR Code for 2FA setup"
                  class="w-48 h-48"
                >
              </div>
              <button
                type="button"
                class="d-btn d-btn-primary d-btn-sm"
                @click="proceedToVerify"
              >
                {{ t('next') }}
              </button>
            </div>

            <!-- Step 5: Enter 2FA code -->
            <div v-if="currentStep === 5" class="space-y-4">
              <h4 class="text-lg font-medium dark:text-white text-slate-800">
                {{ t('2fa-step-verify-totp') }}
              </h4>
              <p class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('mfa-enable-instruction-2') }}
              </p>
              <label for="mfa-totp-verification-code" class="sr-only">{{ t('verification-code') }}</label>
              <input
                id="mfa-totp-verification-code"
                v-model="mfaVerificationCode"
                type="text"
                inputmode="numeric"
                :placeholder="t('verification-code')"
                :aria-label="t('verification-code')"
                class="d-input w-full"
                maxlength="6"
                autocomplete="one-time-code"
                @keydown.enter.prevent="verifyAndEnable"
              >
              <button
                type="button"
                class="d-btn d-btn-primary d-btn-sm"
                :class="{ 'opacity-50 cursor-not-allowed': mfaVerifying || !mfaVerificationCode.trim() }"
                :disabled="mfaVerifying || !mfaVerificationCode.trim()"
                @click="verifyAndEnable"
              >
                <Spinner v-if="mfaVerifying" size="w-4 h-4" class="mr-2" color="fill-white text-blue-300" />
                {{ t('2fa-verify-and-enable') }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<route lang="yaml">
path: /settings/account/manage-2fa
meta:
  layout: settings
</route>
