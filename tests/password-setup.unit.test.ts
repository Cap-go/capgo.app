import type { User } from '../src/services/consoleClient'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyPasswordSetMetadataToUser,
  buildPasswordManagerRules,
  buildPasswordSetMetadata,
  dismissPasswordSetupPrompt,
  isPasswordResetCaptchaError,
  isPasswordSetupPromptDismissed,
  needsPasswordSetup,
  PASSWORD_RULES_ATTR,
  requiresRecoveryForPasswordSetup,
  savePasswordToBrowserManager,
} from '../src/utils/passwordSetup'

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'user-1',
    aud: 'authenticated',
    email: 'dev@example.com',
    created_at: '2026-01-01T00:00:00Z',
    app_metadata: {},
    user_metadata: {},
    ...overrides,
  }
}

describe('passwordSetup helpers', () => {
  const storageMap = new Map<string, string>()

  beforeEach(() => {
    storageMap.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => { storageMap.set(key, value) },
      removeItem: (key: string) => { storageMap.delete(key) },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('detects passwordless and GitHub OAuth accounts that have not yet set a password', () => {
    expect(needsPasswordSetup(null)).toBe(false)
    expect(needsPasswordSetup(undefined)).toBe(false)
    expect(needsPasswordSetup(makeUser({ app_metadata: { provider: 'email', providers: ['email'] } }))).toBe(false)

    // Passwordless signup
    expect(needsPasswordSetup(makeUser({ user_metadata: { signup_auth_method: 'passwordless' } }))).toBe(true)

    // GitHub OAuth via app_metadata.provider
    expect(needsPasswordSetup(makeUser({ app_metadata: { provider: 'github', providers: ['github'] } }))).toBe(true)

    // GitHub OAuth via identities without email identity
    expect(needsPasswordSetup(makeUser({ identities: [{ provider: 'github' }] }))).toBe(true)

    // GitHub primary provider with linked email provider or email identity is not GitHub-only
    expect(needsPasswordSetup(makeUser({
      app_metadata: { provider: 'github', providers: ['github', 'email'] },
    }))).toBe(false)
    expect(needsPasswordSetup(makeUser({
      app_metadata: { provider: 'github', providers: ['github'] },
      identities: [{ provider: 'github' }, { provider: 'email' }],
    }))).toBe(false)

    // Once password_set_at is recorded, never prompt again
    expect(needsPasswordSetup(makeUser({
      app_metadata: { provider: 'github', providers: ['github'] },
      user_metadata: { signup_auth_method: 'passwordless', password_set_at: '2026-12-10T19:00:00Z' },
    }))).toBe(false)
  })

  it('persists prompt dismissal per user ID in localStorage', () => {
    expect(isPasswordSetupPromptDismissed('user-1')).toBe(false)
    dismissPasswordSetupPrompt('user-1')
    expect(isPasswordSetupPromptDismissed('user-1')).toBe(true)
    expect(isPasswordSetupPromptDismissed('user-2')).toBe(false)
  })

  it('stores credentials in the browser PasswordCredential manager when available', async () => {
    const store = vi.fn(async () => {})
    const constructed: Array<{ id: string, password: string }> = []
    class FakePasswordCredential {
      id: string
      password: string
      constructor(data: { id: string, password: string }) {
        this.id = data.id
        this.password = data.password
        constructed.push(data)
      }
    }
    vi.stubGlobal('PasswordCredential', FakePasswordCredential)
    vi.stubGlobal('navigator', { credentials: { store } })

    const saved = await savePasswordToBrowserManager('  dev@example.com ', 'StrongPass123!')
    expect(saved).toBe(true)
    expect(constructed).toEqual([{ id: 'dev@example.com', password: 'StrongPass123!' }])
    expect(store).toHaveBeenCalledTimes(1)
  })

  it('fails safely without throwing when Credential Management API is unavailable or rejects', async () => {
    vi.stubGlobal('PasswordCredential', undefined)
    expect(await savePasswordToBrowserManager('dev@example.com', 'StrongPass123!')).toBe(false)

    class ThrowingCredential {
      constructor() {
        throw new Error('blocked')
      }
    }
    vi.stubGlobal('PasswordCredential', ThrowingCredential)
    vi.stubGlobal('navigator', { credentials: { store: vi.fn() } })
    expect(await savePasswordToBrowserManager('dev@example.com', 'StrongPass123!')).toBe(false)

    class RejectingCredential {
      constructor(_data: { id: string, password: string }) {}
    }
    const rejectingStore = vi.fn(async () => {
      throw new Error('blocked')
    })
    vi.stubGlobal('PasswordCredential', RejectingCredential)
    vi.stubGlobal('navigator', { credentials: { store: rejectingStore } })
    expect(await savePasswordToBrowserManager('dev@example.com', 'StrongPass123!')).toBe(false)
    expect(rejectingStore).toHaveBeenCalledTimes(1)
    expect(PASSWORD_RULES_ATTR).toContain('minlength: 6')
  })

  it('builds and applies password-set metadata so needsPasswordSetup becomes false', () => {
    const metadata = buildPasswordSetMetadata('2026-12-10T21:30:00.000Z')
    expect(metadata).toEqual({
      signup_auth_method: 'password',
      password_set_at: '2026-12-10T21:30:00.000Z',
    })

    const passwordlessUser = makeUser({ user_metadata: { signup_auth_method: 'passwordless', existing: true } })
    expect(needsPasswordSetup(passwordlessUser)).toBe(true)

    const updatedUser = applyPasswordSetMetadataToUser(passwordlessUser, metadata)
    expect(updatedUser?.user_metadata).toEqual({
      existing: true,
      signup_auth_method: 'password',
      password_set_at: '2026-12-10T21:30:00.000Z',
    })
    expect(needsPasswordSetup(updatedUser)).toBe(false)
    expect(applyPasswordSetMetadataToUser(null, metadata)).toBeNull()
  })

  it('detects recovery-required and captcha-failure password update errors', () => {
    expect(requiresRecoveryForPasswordSetup({ code: 'current_password_required' })).toBe(true)
    expect(requiresRecoveryForPasswordSetup({ code: 'reauthentication_needed' })).toBe(true)
    expect(requiresRecoveryForPasswordSetup({ code: 'current_password_mismatch' })).toBe(false)
    expect(requiresRecoveryForPasswordSetup(null)).toBe(false)

    expect(isPasswordResetCaptchaError({ code: 'captcha_failed' })).toBe(true)
    expect(isPasswordResetCaptchaError({ message: 'Captcha protection: request disallowed' })).toBe(true)
    expect(isPasswordResetCaptchaError({ code: 'rate_limit', message: 'Too many requests' })).toBe(false)
  })

  it('builds passwordrules attribute from effective organization password policies', () => {
    expect(buildPasswordManagerRules()).toBe(PASSWORD_RULES_ATTR)
    expect(buildPasswordManagerRules({
      min_length: 24,
      require_uppercase: true,
      require_number: true,
      require_special: true,
    })).toBe('minlength: 24; required: lower; required: upper; required: digit; required: [-!@#$%^&*_+=?];')

    expect(buildPasswordManagerRules({
      min_length: 12,
      require_uppercase: false,
      require_number: false,
      require_special: false,
    })).toBe('minlength: 12; required: lower;')

    expect(buildPasswordManagerRules({ min_length: 3 })).toContain('minlength: 6;')
    expect(buildPasswordManagerRules({ min_length: 100 })).toContain('minlength: 72;')
  })
})
