import type { TurnstileComponentRef } from '~/utils/turnstile'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { useConsole } from '~/services/console'
import { getConsoleWebOrigin } from '~/services/consoleApiHost'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { isPasswordResetCaptchaError } from '~/utils/passwordSetup'

interface UsePasswordSetupRecoveryOptions {
  redirectPath: string
  captchaEnabled?: (requiresSetupEmail: boolean) => boolean
  onError: (message: string) => void
  onSent?: () => void
  clearRequiredOnSent?: boolean
}

export function usePasswordSetupRecovery(options: UsePasswordSetupRecoveryOptions) {
  const capgo = useConsole()
  const { t } = useI18n()

  const requiresSetupEmail = ref(false)
  const setupLinkSent = ref(false)
  const isSendingSetupLink = ref(false)
  const captchaKey = ref(getRuntimeConfig().captchaKey)
  const captcha = useConsoleTurnstileCaptcha(captchaKey, {
    enabled: options.captchaEnabled
      ? () => options.captchaEnabled!(requiresSetupEmail.value)
      : undefined,
  })
  const {
    turnstileToken,
    shouldBlockForCaptcha,
    useCaptchaFallback,
    handleCaptchaUnavailable,
    resetCaptchaWidget,
    clearCaptchaInitTimeout,
  } = captcha

  function bindCaptchaComponent(el: unknown) {
    captcha.captchaComponent.value = el as TurnstileComponentRef
  }

  function setTurnstileToken(token: string) {
    turnstileToken.value = token
  }

  function formatResetEmailError(resetError: { code?: string, message?: string }) {
    if (isPasswordResetCaptchaError(resetError))
      return t('captcha-fail')
    return resetError.message || t('account-password-error')
  }

  function markSent() {
    if (options.clearRequiredOnSent)
      requiresSetupEmail.value = false
    setupLinkSent.value = true
    toast.success(t('passwordless-setup-link-sent'))
    options.onSent?.()
  }

  async function sendPasswordSetupEmail(email: string): Promise<boolean> {
    if (!email) {
      options.onError(t('account-password-error'))
      return false
    }
    if (isSendingSetupLink.value)
      return false

    const redirectTo = `${getConsoleWebOrigin()}${options.redirectPath}`

    if (useCaptchaFallback()) {
      isSendingSetupLink.value = true
      setupLinkSent.value = false
      try {
        const { error: fallbackError } = await requestConsoleCaptchaFallbackEmail(email, 'recover', redirectTo)
        if (fallbackError) {
          options.onError(t('account-password-error'))
          return false
        }
        markSent()
        return true
      }
      catch (err) {
        console.error('Failed to send password setup email via CAPTCHA fallback', err)
        options.onError(t('account-password-error'))
        return false
      }
      finally {
        isSendingSetupLink.value = false
      }
    }

    if (shouldBlockForCaptcha()) {
      requiresSetupEmail.value = true
      return false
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
    catch (err) {
      console.error('Failed to send password setup email', err)
      options.onError(t('account-password-error'))
      return false
    }
    finally {
      if (captchaKey.value)
        resetCaptchaWidget()
      isSendingSetupLink.value = false
    }

    if (resetError) {
      options.onError(formatResetEmailError(resetError))
      return false
    }

    markSent()
    return true
  }

  function resetRecoveryState() {
    requiresSetupEmail.value = false
    setupLinkSent.value = false
    turnstileToken.value = ''
    clearCaptchaInitTimeout()
  }

  return {
    captchaKey,
    turnstileToken,
    requiresSetupEmail,
    setupLinkSent,
    isSendingSetupLink,
    shouldBlockForCaptcha,
    useCaptchaFallback,
    handleCaptchaUnavailable,
    resetCaptchaWidget,
    bindCaptchaComponent,
    setTurnstileToken,
    sendPasswordSetupEmail,
    resetRecoveryState,
  }
}

export type PasswordSetupRecovery = ReturnType<typeof usePasswordSetupRecovery>
