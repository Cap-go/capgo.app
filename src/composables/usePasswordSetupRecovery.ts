import type { TurnstileComponentRef } from '~/utils/turnstile'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { useConsoleTurnstileCaptcha } from '~/composables/useConsoleTurnstileCaptcha'
import { useConsole } from '~/services/console'
import { requestConsoleCaptchaFallbackEmail } from '~/services/consoleCaptchaFallback'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { buildAuthRedirectUrl } from '~/utils/authRedirect'
import { isPasswordResetCaptchaError } from '~/utils/passwordSetup'

interface UsePasswordSetupRecoveryOptions<TRequestScope = undefined> {
  redirectPath: string
  captchaEnabled?: (requiresSetupEmail: boolean) => boolean
  onError: (message: string) => void
  /**
   * Captures the account scope (for example user id and auth generation) before the
   * email request is awaited. When the scope changed by the time the request
   * succeeds, the success path is skipped so it cannot act on another account.
   */
  getRequestScope?: () => TRequestScope
  isSameRequestScope?: (a: TRequestScope, b: TRequestScope) => boolean
  onSent?: (requestScope: TRequestScope) => void
  clearRequiredOnSent?: boolean
}

export function usePasswordSetupRecovery<TRequestScope = undefined>(options: UsePasswordSetupRecoveryOptions<TRequestScope>) {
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

  function captureRequestScope(): TRequestScope {
    return options.getRequestScope ? options.getRequestScope() : undefined as TRequestScope
  }

  function isRequestScopeCurrent(requestScope: TRequestScope) {
    if (!options.getRequestScope)
      return true
    const current = options.getRequestScope()
    return options.isSameRequestScope
      ? options.isSameRequestScope(requestScope, current)
      : Object.is(requestScope, current)
  }

  function markSent(requestScope: TRequestScope) {
    if (!isRequestScopeCurrent(requestScope))
      return
    if (options.clearRequiredOnSent)
      requiresSetupEmail.value = false
    setupLinkSent.value = true
    toast.success(t('passwordless-setup-link-sent'))
    options.onSent?.(requestScope)
  }

  async function sendPasswordSetupEmail(email: string): Promise<boolean> {
    if (!email) {
      options.onError(t('account-password-error'))
      return false
    }
    if (isSendingSetupLink.value)
      return false

    const redirectTo = buildAuthRedirectUrl(options.redirectPath)
    const requestScope = captureRequestScope()

    if (useCaptchaFallback()) {
      isSendingSetupLink.value = true
      setupLinkSent.value = false
      try {
        const { error: fallbackError } = await requestConsoleCaptchaFallbackEmail(email, 'recover', redirectTo)
        if (fallbackError) {
          if (isRequestScopeCurrent(requestScope))
            options.onError(t('account-password-error'))
          return false
        }
        markSent(requestScope)
        return true
      }
      catch (err) {
        console.error('Failed to send password setup email via CAPTCHA fallback', err)
        if (isRequestScopeCurrent(requestScope))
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
      if (isRequestScopeCurrent(requestScope))
        options.onError(t('account-password-error'))
      return false
    }
    finally {
      if (captchaKey.value && isRequestScopeCurrent(requestScope))
        resetCaptchaWidget()
      isSendingSetupLink.value = false
    }

    if (resetError) {
      if (isRequestScopeCurrent(requestScope))
        options.onError(formatResetEmailError(resetError))
      return false
    }

    markSent(requestScope)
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
