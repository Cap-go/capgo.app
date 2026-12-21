import type { User } from '~/services/consoleClient'

export interface PasswordManagerPolicy {
  min_length?: number
  require_uppercase?: boolean
  require_number?: boolean
  require_special?: boolean
}

const AUTH_MIN_PASSWORD_LENGTH = 6
const AUTH_MAX_PASSWORD_LENGTH = 72

export function buildPasswordManagerRules(policy?: PasswordManagerPolicy | null): string {
  const rawMinLength = policy?.min_length
  const minLength = typeof rawMinLength === 'number' && Number.isFinite(rawMinLength)
    ? Math.min(Math.max(Math.ceil(rawMinLength), AUTH_MIN_PASSWORD_LENGTH), AUTH_MAX_PASSWORD_LENGTH)
    : AUTH_MIN_PASSWORD_LENGTH
  const rules = [`minlength: ${minLength}`, 'required: lower']

  if (policy?.require_uppercase ?? true)
    rules.push('required: upper')
  if (policy?.require_number ?? true)
    rules.push('required: digit')
  if (policy?.require_special ?? true)
    rules.push('required: [-!@#$%^&*_+=?]')

  return `${rules.join('; ')};`
}

export const PASSWORD_RULES_ATTR = buildPasswordManagerRules()

const DISMISS_STORAGE_PREFIX = 'capgo.password-setup-dismissed.'

export interface PasswordSetMetadata extends Record<string, unknown> {
  signup_auth_method: 'password'
  password_set_at: string
}

export function buildPasswordSetMetadata(timestamp = new Date().toISOString()): PasswordSetMetadata {
  return {
    signup_auth_method: 'password',
    password_set_at: timestamp,
  }
}

export function applyPasswordSetMetadataToUser(
  user: User | null | undefined,
  metadata: PasswordSetMetadata,
): User | null | undefined {
  if (!user)
    return user
  return {
    ...user,
    user_metadata: {
      ...user.user_metadata,
      ...metadata,
    },
  }
}

export function requiresRecoveryForPasswordSetup(error: { code?: string } | null | undefined): boolean {
  return error?.code === 'current_password_required' || error?.code === 'reauthentication_needed'
}

export function isPasswordResetCaptchaError(error: { code?: string, message?: string } | null | undefined): boolean {
  return error?.code === 'captcha_failed' || Boolean(error?.message?.toLowerCase().includes('captcha'))
}

/**
 * Returns true when a signed-in account was created via passwordless signup or
 * GitHub OAuth and does not yet have a user-chosen password saved.
 */
export function needsPasswordSetup(authUser: User | null | undefined): boolean {
  if (!authUser)
    return false
  if (authUser.user_metadata?.password_set_at)
    return false
  if (authUser.user_metadata?.signup_auth_method === 'passwordless')
    return true
  const primaryProvider = typeof authUser.app_metadata?.provider === 'string'
    ? authUser.app_metadata.provider
    : undefined
  const providers = Array.isArray(authUser.app_metadata?.providers)
    ? authUser.app_metadata.providers
    : []
  const identities = Array.isArray(authUser.identities)
    ? authUser.identities
    : []

  const hasEmailProvider = primaryProvider === 'email'
    || providers.includes('email')
    || identities.some(identity => identity?.provider === 'email')
  if (hasEmailProvider)
    return false

  return primaryProvider === 'github'
    || providers.includes('github')
    || identities.some(identity => identity?.provider === 'github')
}

export function isPasswordSetupPromptDismissed(userId: string | null | undefined): boolean {
  if (!userId)
    return false
  try {
    return globalThis.localStorage?.getItem(`${DISMISS_STORAGE_PREFIX}${userId}`) === '1'
  }
  catch {
    return false
  }
}

export function dismissPasswordSetupPrompt(userId: string | null | undefined): void {
  if (!userId)
    return
  try {
    globalThis.localStorage?.setItem(`${DISMISS_STORAGE_PREFIX}${userId}`, '1')
  }
  catch {
    // Ignore storage quota or private browsing errors.
  }
}

/**
 * Progressively stores the newly set email + password in browser password
 * managers via the Credential Management API (Chrome, Edge, Chromium) after an
 * SPA submit. Safe no-op on browsers that do not support PasswordCredential.
 */
export async function savePasswordToBrowserManager(email: string, password: string): Promise<boolean> {
  const trimmedEmail = email.trim()
  if (!trimmedEmail || !password)
    return false
  try {
    const win = globalThis as unknown as {
      PasswordCredential?: new (data: { id: string, password: string }) => Credential
      navigator?: { credentials?: { store?: (credential: Credential) => Promise<unknown> } }
    }
    if (typeof win.PasswordCredential !== 'function' || typeof win.navigator?.credentials?.store !== 'function')
      return false
    const credential = new win.PasswordCredential({ id: trimmedEmail, password })
    await win.navigator.credentials.store(credential)
    return true
  }
  catch {
    return false
  }
}
