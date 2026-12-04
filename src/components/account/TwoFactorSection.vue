<script setup lang="ts">
import type { Factor } from '~/services/consoleClient'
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
import { useMainStore } from '~/stores/main'
import { safeResetTurnstile } from '~/utils/turnstile'

const props = defineProps<{
  /** The user has at least one passkey: a passkey sign-in skips the 2FA code. */
  hasPasskeys?: boolean
}>()
const emit = defineEmits<{ 'update:enabled': [enabled: boolean] }>()

const { t } = useI18n()
const capgo = useConsole()
const main = useMainStore()
const dialogStore = useDialogV2Store()
const route = useRoute()
const router = useRouter()

const isLoading = ref(true)
const factors = ref<Factor[]>([])
const mfaEnabled = computed(() => factors.value.length > 0)
const showWizard = ref(false)

watch(mfaEnabled, enabled => emit('update:enabled', enabled))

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

function factorName(factor: Factor) {
  return factor.friendly_name || t('authenticator-app')
}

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
  const { error } = await sendEmailOtpVerification(
    capgo,
    otpEmail.value,
    savedCaptchaToken.value || undefined,
    'setup_2fa',
  )
  otpSending.value = false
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
  const { data, error: verifyError } = await verifyEmailOtp(capgo, token)
  otpVerificationLoading.value = false

  if (verifyError || !data?.verified_at) {
    toast.error(t('verification-failed'))
    console.error('Cannot verify email OTP', verifyError)
    return
  }

  toast.success(t('email-otp-verified'))
  await enrollTotp()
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

  const { data: challenge, error: challengeError } = await capgo.auth.mfa.challenge({
    factorId: enrolledFactorId.value,
  })

  if (challengeError) {
    toast.error(t('mfa-fail'))
    console.error('Cannot create MFA challenge', challengeError)
    mfaVerifying.value = false
    return
  }

  const { error: verifyError } = await capgo.auth.mfa.verify({
    factorId: enrolledFactorId.value,
    challengeId: challenge.id,
    code,
  })

  mfaVerifying.value = false

  if (verifyError) {
    toast.error(t('mfa-invalid-code'))
    return
  }

  toast.success(t('mfa-enabled'))
  const now = new Date().toISOString()
  factors.value = [...factors.value, { id: enrolledFactorId.value, factor_type: 'totp', status: 'verified', created_at: now, updated_at: now }]
  // The factor is verified now: it must survive leaving the page.
  enrolledFactorId.value = ''
  resetWizard()
  showWizard.value = false
}

async function removeFactor(factor: Factor) {
  dialogStore.openDialog({
    title: t('alert-2fa-disable'),
    description: t('alert-disable-2fa-confirm'),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      { text: t('disable'), role: 'danger', id: 'confirm-button' },
    ],
  })
  if (await dialogStore.onDialogDismiss())
    return

  const { error: unregisterError } = await capgo.auth.mfa.unenroll({ factorId: factor.id })
  if (unregisterError) {
    toast.error(t('mfa-fail'))
    console.error('Cannot unregister MFA', unregisterError)
    return
  }

  factors.value = factors.value.filter(item => item.id !== factor.id)
  toast.success(t('2fa-disabled'))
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

async function dropPendingFactor() {
  if (enrolledFactorId.value)
    await capgo.auth.mfa.unenroll({ factorId: enrolledFactorId.value })
}

async function cancelSetup() {
  await dropPendingFactor()
  resetWizard()
  showWizard.value = false
}

async function cleanupUnverifiedFactors(all: Factor[]) {
  const unverified = all.filter(f => f.status === 'unverified')
  if (unverified.length > 0)
    await Promise.all(unverified.map(f => capgo.auth.mfa.unenroll({ factorId: f.id })))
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

  return dayjs().isBefore(dayjs(data.email_otp_verified_at).add(1, 'hour'))
}

// Opens the setup steps; skips the email check when one was done in the last hour.
async function startSetup() {
  resetWizard()
  showWizard.value = true
  if (await loadOtpVerificationStatus())
    await enrollTotp()
}

onMounted(async () => {
  const { data: mfaFactors, error } = await capgo.auth.mfa.listFactors()
  if (error) {
    console.error('Cannot get MFA factors', error)
    isLoading.value = false
    return
  }

  await cleanupUnverifiedFactors(mfaFactors.all)
  factors.value = mfaFactors.all.filter(f => f.status === 'verified')
  emit('update:enabled', mfaEnabled.value)
  isLoading.value = false

  // Org 2FA enforcement sends users here with ?setup2fa=true.
  if (route.query.setup2fa === 'true') {
    await router.replace({ query: {} })
    await nextTick()
    if (!mfaEnabled.value)
      await startSetup()
  }
})

onBeforeUnmount(async () => {
  clearOtpSendCooldownTimer()
  await dropPendingFactor()
})
</script>

<template>
  <section class="space-y-4" data-test="two-factor-section">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="space-y-1">
        <h3 class="text-xl font-semibold dark:text-white text-slate-800">
          {{ t('two-factor-authentication') }}
        </h3>
        <p class="text-sm text-slate-500 dark:text-slate-400">
          {{ t('two-factor-description') }}
        </p>
      </div>
      <button
        v-if="!isLoading && !mfaEnabled && !showWizard"
        type="button"
        class="d-btn d-btn-primary d-btn-sm shrink-0"
        data-test="add-totp"
        @click="startSetup"
      >
        {{ t('add-authenticator-app') }}
      </button>
    </div>

    <div v-if="isLoading" class="flex justify-center py-6">
      <Spinner size="w-8 h-8" color="fill-blue-500 text-gray-200 dark:text-gray-600" />
    </div>

    <template v-else>
      <ul v-if="mfaEnabled" class="border divide-y rounded-lg divide-slate-200 border-slate-200 dark:divide-white/10 dark:border-white/10">
        <li v-for="factor in factors" :key="factor.id" class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" data-test="totp-row">
          <div class="min-w-0">
            <p class="font-medium truncate dark:text-white text-slate-800">
              {{ factorName(factor) }}
            </p>
            <p class="text-sm text-slate-500 dark:text-slate-400">
              {{ t('passkey-created', { date: formatLocalDate(factor.created_at) }) }}
            </p>
          </div>
          <button type="button" class="d-btn d-btn-outline d-btn-error d-btn-sm shrink-0" data-test="totp-remove" @click="removeFactor(factor)">
            {{ t('remove') }}
          </button>
        </li>
      </ul>
      <p v-else-if="!showWizard" class="text-sm text-slate-500 dark:text-slate-400" data-test="totp-empty">
        {{ t('two-factor-off') }}
      </p>

      <div v-if="mfaEnabled && props.hasPasskeys" role="note" class="flex gap-3 p-3 text-sm rounded-lg bg-blue-50 text-slate-700 dark:bg-slate-700/50 dark:text-slate-200" data-test="totp-passkey-note">
        <svg class="w-5 h-5 shrink-0 text-blue-600 dark:text-azure-400" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
        </svg>
        <span>{{ t('two-factor-passkey-note') }}</span>
      </div>

      <!-- Setup steps -->
      <div v-if="showWizard" class="space-y-8 pt-2" data-test="totp-setup">
        <nav class="flex items-center justify-center">
          <ol class="flex items-center space-x-2 sm:space-x-4">
            <li v-for="step in totalSteps" :key="step" class="flex items-center">
              <div class="flex items-center">
                <div
                  v-if="step < currentStep"
                  class="flex items-center justify-center w-8 h-8 rounded-full bg-blue-500 text-white shrink-0"
                >
                  <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke-width="3" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                  </svg>
                </div>
                <div
                  v-else-if="step === currentStep"
                  class="flex items-center justify-center w-8 h-8 rounded-full border-2 border-blue-500 text-blue-600 dark:text-blue-400 font-semibold text-sm shrink-0"
                >
                  {{ step }}
                </div>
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
              <div
                v-if="step < totalSteps"
                class="w-6 sm:w-10 h-0.5 mx-1"
                :class="step < currentStep ? 'bg-blue-500' : 'bg-slate-300 dark:bg-slate-600'"
              />
            </li>
          </ol>
        </nav>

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
                :class="{ 'opacity-50 cursor-not-allowed': otpVerificationLoading || !otpVerificationCode }"
                :disabled="otpVerificationLoading || !otpVerificationCode"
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
              :class="{ 'opacity-50 cursor-not-allowed': mfaVerifying || !mfaVerificationCode }"
              :disabled="mfaVerifying || !mfaVerificationCode"
              @click="verifyAndEnable"
            >
              <Spinner v-if="mfaVerifying" size="w-4 h-4" class="mr-2" color="fill-white text-blue-300" />
              {{ t('2fa-verify-and-enable') }}
            </button>
          </div>

          <div class="pt-4">
            <button type="button" class="d-btn d-btn-ghost d-btn-sm" data-test="totp-cancel" @click="cancelSetup">
              {{ t('button-cancel') }}
            </button>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>
