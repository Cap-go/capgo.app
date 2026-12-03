import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isPasskeyHost, passkeyErrorKey, passkeysEnabled, passkeysTurnedOff, resetPasskeysEnabledCacheForTests } from '~/services/passkeys'

function client(...results: { data: { passkeys_enabled?: boolean } | null, error: unknown }[]) {
  const getSettings = vi.fn()
  for (const result of results)
    getSettings.mockResolvedValueOnce(result)
  return { auth: { getSettings } } as any
}

beforeEach(() => resetPasskeysEnabledCacheForTests())

describe('console passkeys helpers', () => {
  it('reads passkeys_enabled once per page load', async () => {
    const capgo = client({ data: { passkeys_enabled: true }, error: null })
    expect(await passkeysEnabled(capgo)).toBe(true)
    expect(await passkeysEnabled(capgo)).toBe(true)
    expect(capgo.auth.getSettings).toHaveBeenCalledTimes(1)
  })

  it('treats a missing flag as off and retries after a failed settings call', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const capgo = client({ data: null, error: new Error('offline') }, { data: {}, error: null })
    expect(await passkeysEnabled(capgo)).toBe(false)
    expect(await passkeysEnabled(capgo)).toBe(false)
    expect(capgo.auth.getSettings).toHaveBeenCalledTimes(2)
  })

  it('reports passkeys as turned off only when the auth provider answered so', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failed = client({ data: null, error: new Error('offline') })
    expect(await passkeysTurnedOff(failed)).toBe(false)

    resetPasskeysEnabledCacheForTests()
    expect(await passkeysTurnedOff(client({ data: { passkeys_enabled: true }, error: null }))).toBe(false)

    resetPasskeysEnabledCacheForTests()
    expect(await passkeysTurnedOff(client({ data: { passkeys_enabled: false }, error: null }))).toBe(true)

    resetPasskeysEnabledCacheForTests()
    expect(await passkeysTurnedOff(client({ data: {}, error: null }))).toBe(true)
  })

  it('offers passkeys only on hosts the relying party ID covers', () => {
    for (const host of ['console.capgo.app', 'capgo.app', 'localhost', 'Console.Capgo.App'])
      expect(isPasskeyHost(host)).toBe(true)
    for (const host of ['console.capgo.com.cn', 'capgo.app.evil.example', 'notcapgo.app', '127.0.0.1', 'preview.pages.dev'])
      expect(isPasskeyHost(host)).toBe(false)
  })

  it('maps passkey errors to messages and stays quiet on a closed prompt', () => {
    expect(passkeyErrorKey({ code: 'webauthn_cancelled' }, 'fallback')).toBeNull()
    expect(passkeyErrorKey({ code: 'webauthn_credential_exists' }, 'fallback')).toBe('passkey-already-registered')
    expect(passkeyErrorKey({ code: 'too_many_passkeys' }, 'fallback')).toBe('passkey-too-many')
    expect(passkeyErrorKey({ code: 'insufficient_aal' }, 'fallback')).toBe('passkey-needs-2fa-session')
    expect(passkeyErrorKey({ code: 'captcha_failed' }, 'fallback')).toBe('captcha-fail')
    expect(passkeyErrorKey({ code: 'webauthn_verification_failed' }, 'fallback')).toBe('fallback')
    expect(passkeyErrorKey({}, 'fallback')).toBe('fallback')
  })
})
