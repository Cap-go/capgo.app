import type { ConsoleAuthError } from '~/services/consoleAuth'
import type { ConsoleClient } from '~/services/consoleClient'
import { Capacitor } from '@capacitor/core'
import { browserSupportsWebAuthn } from '@simplewebauthn/browser'

let settingsCheck: Promise<boolean | null> | null = null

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

/** The auth provider's `passkeys_enabled`, read once per page load; null when the call failed. */
function readPasskeysSetting(capgo: Pick<ConsoleClient, 'auth'>): Promise<boolean | null> {
  settingsCheck ??= capgo.auth.getSettings().then(({ data, error }) => {
    if (error) {
      // Retry on the next call: a transient failure should not decide for the whole visit.
      settingsCheck = null
      console.warn('Cannot read auth settings', error)
      return null
    }
    return data?.passkeys_enabled === true
  })
  return settingsCheck
}

/** Whether the auth provider has passkeys turned on. A failed check counts as off. */
export async function passkeysEnabled(capgo: Pick<ConsoleClient, 'auth'>): Promise<boolean> {
  return (await readPasskeysSetting(capgo)) === true
}

/**
 * True only when the auth provider answered and passkeys are off. A failed check is not a
 * "no": the login page shows the passkey button from the start and hides it only on this.
 */
export async function passkeysTurnedOff(capgo: Pick<ConsoleClient, 'auth'>): Promise<boolean> {
  return (await readPasskeysSetting(capgo)) === false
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
  settingsCheck = null
}
