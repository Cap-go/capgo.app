import type { ConsoleAuthError } from '~/services/consoleAuth'
import type { ConsoleClient } from '~/services/consoleClient'
import { Capacitor } from '@capacitor/core'
import { browserSupportsWebAuthn } from '@simplewebauthn/browser'

let enabledCheck: Promise<boolean> | null = null

/**
 * Hosts our passkeys' relying party ID covers: capgo.app in production, localhost
 * for local dev. The browser refuses the ceremony anywhere else (console.capgo.com.cn,
 * preview hosts).
 */
export function isPasskeyHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return host === 'localhost' || host === 'capgo.app' || host.endsWith('.capgo.app')
}

/** Passkeys need a capgo.app web origin, so not the native app's web view either. */
export function passkeysSupportedHere(): boolean {
  if (Capacitor.isNativePlatform() || typeof window === 'undefined')
    return false
  return isPasskeyHost(window.location.hostname) && browserSupportsWebAuthn()
}

/** Whether the auth provider has passkeys turned on (`passkeys_enabled`), checked once per page load. */
export function passkeysEnabled(capgo: Pick<ConsoleClient, 'auth'>): Promise<boolean> {
  enabledCheck ??= capgo.auth.getSettings().then(({ data, error }) => {
    if (error) {
      // Retry on the next call: a transient failure should not hide passkeys for the whole visit.
      enabledCheck = null
      console.warn('Cannot read auth settings', error)
      return false
    }
    return data?.passkeys_enabled === true
  })
  return enabledCheck
}

/** Translation key for a failed passkey action, or null when the user just closed the prompt. */
export function passkeyErrorKey(error: { code?: ConsoleAuthError['code'] }, fallback: string): string | null {
  switch (error.code) {
    case 'webauthn_cancelled':
      return null
    case 'webauthn_credential_exists':
      return 'passkey-already-registered'
    case 'too_many_passkeys':
      return 'passkey-too-many'
    case 'insufficient_aal':
      return 'passkey-needs-2fa-session'
    case 'captcha_failed':
      return 'captcha-fail'
    default:
      return fallback
  }
}

export function resetPasskeysEnabledCacheForTests() {
  enabledCheck = null
}
