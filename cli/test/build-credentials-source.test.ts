import type { StoredCredentialsLookup } from '../src/build/credentials-source'
import { describe, expect, it } from 'bun:test'
import {
  applyStoredLookup,
  decideCredentialsMode,
  formatCredentialSources,
  hasProvidedSigningCredentials,
  lookupStoredCredentials,
  prescanChecksSplitWithStored,
  resolveCredentialLayers,
  splitStoredFallback,
} from '../src/build/credentials-source'

// Placeholder values only: they stand in for secrets and must never show up in summaries.
const LOCAL_IOS = {
  BUILD_CERTIFICATE_BASE64: 'local-cert',
  P12_PASSWORD: 'local-p12',
  APPLE_KEY_ID: 'local-key-id',
  CAPGO_IOS_PROVISIONING_MAP: 'local-map',
  CAPGO_IOS_SCHEME: 'LocalOnlyScheme',
}
const STORED_IOS_KEYS = ['APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT', 'APPLE_KEY_ID', 'BUILD_CERTIFICATE_BASE64', 'CAPGO_IOS_PROVISIONING_MAP', 'P12_PASSWORD']

/** Runs the full decision the way `build request` does: decide, look up, fall back, merge. */
async function resolve(input: {
  useStoredCredentials?: boolean
  cli?: Record<string, string>
  env?: Record<string, string>
  saved?: Record<string, string> | null
  lookup: StoredCredentialsLookup
  platform?: 'ios' | 'android'
}) {
  let decision = decideCredentialsMode({
    useStoredCredentials: input.useStoredCredentials,
    providedSigning: hasProvidedSigningCredentials(input.platform ?? 'ios', input.cli, input.env),
  })
  let lookedUp = false
  let storedKeys: string[] | null = null
  if (decision.needsLookup) {
    lookedUp = true
    if (input.lookup.status === 'available')
      storedKeys = input.lookup.keys
    decision = applyStoredLookup(decision, input.lookup)
  }
  const resolved = resolveCredentialLayers({
    platform: input.platform ?? 'ios',
    mode: decision.mode,
    cli: input.cli,
    env: input.env,
    saved: input.saved,
    storedKeys,
  })
  return { decision, lookedUp, ...resolved }
}

describe('build request credential precedence', () => {
  it('uses the stored credentials when the command gives none', async () => {
    const result = await resolve({ saved: null, lookup: { status: 'available', keys: STORED_IOS_KEYS } })
    expect(result.decision.mode).toBe('stored')
    expect(result.credentials).toEqual({})
    for (const key of STORED_IOS_KEYS)
      expect(result.sources[key]).toBe('stored')
  })

  it('lets the stored credentials win over the local saved file, which only fills missing keys', async () => {
    const result = await resolve({ saved: LOCAL_IOS, lookup: { status: 'available', keys: STORED_IOS_KEYS } })
    expect(result.decision.mode).toBe('stored')
    // Only the key Capgo does not store comes from the local file.
    expect(result.credentials).toEqual({ CAPGO_IOS_SCHEME: 'LocalOnlyScheme' })
    expect(result.sources.P12_PASSWORD).toBe('stored')
    expect(result.sources.BUILD_CERTIFICATE_BASE64).toBe('stored')
    expect(result.sources.CAPGO_IOS_SCHEME).toBe('local-file')
  })

  it('does not count non-signing flags (store review, release notes) as provided credentials', async () => {
    const result = await resolve({
      cli: { CAPGO_STORE_SUBMIT_REVIEW: 'true', CAPGO_STORE_RELEASE_NOTES: 'notes' },
      saved: LOCAL_IOS,
      lookup: { status: 'available', keys: STORED_IOS_KEYS },
    })
    expect(result.decision.mode).toBe('stored')
    expect(result.credentials.CAPGO_STORE_SUBMIT_REVIEW).toBe('true')
    expect(result.credentials.P12_PASSWORD).toBeUndefined()
  })

  it('lets an explicit flag override a stored key', async () => {
    const result = await resolve({
      useStoredCredentials: true,
      cli: { P12_PASSWORD: 'flag-p12' },
      saved: LOCAL_IOS,
      lookup: { status: 'available', keys: STORED_IOS_KEYS },
    })
    expect(result.decision.mode).toBe('stored')
    expect(result.credentials.P12_PASSWORD).toBe('flag-p12')
    expect(result.sources.P12_PASSWORD).toBe('flag')
    // The local file still never shadows a stored key.
    expect(result.credentials.BUILD_CERTIFICATE_BASE64).toBeUndefined()
    expect(result.sources.BUILD_CERTIFICATE_BASE64).toBe('stored')
  })

  it('puts env vars above stored keys and flags above env vars', async () => {
    const result = await resolve({
      useStoredCredentials: true,
      cli: { APPLE_KEY_ID: 'flag-key' },
      env: { APPLE_KEY_ID: 'env-key', APPLE_ISSUER_ID: 'env-issuer' },
      lookup: { status: 'available', keys: STORED_IOS_KEYS },
    })
    expect(result.credentials.APPLE_KEY_ID).toBe('flag-key')
    expect(result.credentials.APPLE_ISSUER_ID).toBe('env-issuer')
    expect(result.sources.APPLE_ISSUER_ID).toBe('env')
  })

  it('ignores the other platform\'s signing env vars (CI exporting both)', async () => {
    const result = await resolve({
      platform: 'android',
      env: { APPLE_KEY_ID: 'env-key-id', P12_PASSWORD: 'env-p12' },
      saved: null,
      lookup: { status: 'available', keys: ['ANDROID_KEYSTORE_FILE', 'KEYSTORE_KEY_ALIAS', 'KEYSTORE_KEY_PASSWORD'] },
    })
    expect(result.lookedUp).toBe(true)
    expect(result.decision.mode).toBe('stored')
  })

  it('keeps the legacy local merge when signing credentials come from flags or env vars', async () => {
    const result = await resolve({
      env: { P12_PASSWORD: 'env-p12' },
      saved: LOCAL_IOS,
      lookup: { status: 'available', keys: STORED_IOS_KEYS },
    })
    expect(result.lookedUp).toBe(false)
    expect(result.decision.mode).toBe('local')
    expect(result.credentials.P12_PASSWORD).toBe('env-p12')
    expect(result.credentials.BUILD_CERTIFICATE_BASE64).toBe('local-cert')
  })

  it('falls back to the local saved file without app admin rights', async () => {
    const result = await resolve({ saved: LOCAL_IOS, lookup: { status: 'denied' } })
    expect(result.decision.mode).toBe('local')
    expect(result.decision.reason).toContain('app.update_settings')
    expect(result.credentials).toEqual(LOCAL_IOS)
    expect(Object.values(result.sources).every(source => source === 'local-file')).toBe(true)
  })

  it('falls back to the local saved file when nothing is stored', async () => {
    const result = await resolve({ saved: LOCAL_IOS, lookup: { status: 'none' } })
    expect(result.decision.mode).toBe('local')
    expect(result.credentials).toEqual(LOCAL_IOS)
  })

  it('falls back to the local saved file when the lookup fails', async () => {
    const result = await resolve({ saved: LOCAL_IOS, lookup: { status: 'error', message: 'network down' } })
    expect(result.decision.mode).toBe('local')
    expect(result.credentials).toEqual(LOCAL_IOS)
  })

  it('returns no credentials when nothing is stored and there is no local file (caller errors on missing keys)', async () => {
    const result = await resolve({ saved: null, lookup: { status: 'none' } })
    expect(result.decision.mode).toBe('local')
    expect(result.credentials).toEqual({})
  })

  it('uses only the local saved file with the explicit opt-out, without any lookup', async () => {
    const result = await resolve({ useStoredCredentials: false, saved: LOCAL_IOS, lookup: { status: 'available', keys: STORED_IOS_KEYS } })
    expect(result.lookedUp).toBe(false)
    expect(result.decision.mode).toBe('local')
    expect(result.credentials).toEqual(LOCAL_IOS)
  })

  it('keeps --use-stored-credentials strict: no fallback when stored ones cannot be used', async () => {
    const result = await resolve({ useStoredCredentials: true, saved: LOCAL_IOS, lookup: { status: 'denied' } })
    expect(result.decision.mode).toBe('stored')
    expect(result.decision.required).toBe(true)
    // Unknown stored keys: the local file is not sent so it can never shadow them.
    expect(result.credentials).toEqual({})
  })

  it('keeps a saved empty Xcode version (any machine) so the Xcode prompt stays skipped', async () => {
    const result = await resolve({ saved: { ...LOCAL_IOS, CAPGO_IOS_XCODE_VERSION: '' }, lookup: { status: 'none' } })
    expect(result.credentials.CAPGO_IOS_XCODE_VERSION).toBe('')
  })

  it('mirrors a single Android password unless the other one is stored', () => {
    const local = resolveCredentialLayers({ platform: 'android', mode: 'local', cli: { KEYSTORE_KEY_PASSWORD: 'pw' } })
    expect(local.credentials.KEYSTORE_STORE_PASSWORD).toBe('pw')
    const stored = resolveCredentialLayers({ platform: 'android', mode: 'stored', cli: { KEYSTORE_KEY_PASSWORD: 'pw' }, storedKeys: ['KEYSTORE_STORE_PASSWORD'] })
    expect(stored.credentials.KEYSTORE_STORE_PASSWORD).toBeUndefined()
    expect(stored.sources.KEYSTORE_STORE_PASSWORD).toBe('stored')
  })
})

describe('stored credentials lookup', () => {
  const status = (configured: boolean) => async () => ({ platforms: [{ platform: 'ios', configured, summary: { keys: STORED_IOS_KEYS } }] })

  it('reports available keys', async () => {
    expect(await lookupStoredCredentials('ios', { canUseStored: async () => true, getStatus: status(true) }))
      .toEqual({ status: 'available', keys: STORED_IOS_KEYS })
  })

  it('reports denied without app admin rights', async () => {
    expect(await lookupStoredCredentials('ios', { canUseStored: async () => false, getStatus: status(true) }))
      .toEqual({ status: 'denied' })
  })

  it('reports none when the platform has nothing stored', async () => {
    expect((await lookupStoredCredentials('android', { canUseStored: async () => true, getStatus: status(true) })).status).toBe('none')
    expect((await lookupStoredCredentials('ios', { canUseStored: async () => true, getStatus: status(false) })).status).toBe('none')
  })

  it('falls back with an error when the API does not answer in time', async () => {
    const hang = () => new Promise<never>(() => {})
    const lookup = await lookupStoredCredentials('ios', { canUseStored: async () => true, getStatus: hang }, 20)
    expect(lookup.status).toBe('error')
    expect(applyStoredLookup(decideCredentialsMode({ providedSigning: false }), lookup).mode).toBe('local')
    expect((await lookupStoredCredentials('ios', { canUseStored: hang, getStatus: status(true) }, 20)).status).toBe('error')
  })

  it('never throws on API errors', async () => {
    const failing = async () => {
      throw new Error('Capgo API 403 permission_denied')
    }
    expect((await lookupStoredCredentials('ios', { canUseStored: async () => true, getStatus: failing })).status).toBe('error')
    expect((await lookupStoredCredentials('ios', { canUseStored: failing, getStatus: status(true) })).status).toBe('error')
  })
})

describe('stored-mode fallback layer', () => {
  it('sends local saved file keys as fallback, below the stored set, and flags/env as overrides', async () => {
    const result = await resolve({
      useStoredCredentials: true,
      cli: { CAPGO_STORE_SUBMIT_REVIEW: 'true' },
      env: { APPLE_ISSUER_ID: 'env-issuer' },
      saved: { ...LOCAL_IOS, PLAY_CONFIG_JSON: 'local-play' },
      lookup: { status: 'available', keys: STORED_IOS_KEYS },
    })
    const { sent, fallback } = splitStoredFallback(result.credentials, result.sources)
    expect(sent).toEqual({ CAPGO_STORE_SUBMIT_REVIEW: 'true', APPLE_ISSUER_ID: 'env-issuer' })
    // Never in the override layer, so a key stored after the lookup still wins on Capgo.
    expect(fallback).toEqual({ CAPGO_IOS_SCHEME: 'LocalOnlyScheme', PLAY_CONFIG_JSON: 'local-play' })
  })
})

describe('prescan checks split between the CLI and Capgo', () => {
  it('skips the P12 checks when the certificate is local and its password is stored', () => {
    expect(prescanChecksSplitWithStored({ BUILD_CERTIFICATE_BASE64: 'local-file', P12_PASSWORD: 'stored' }))
      .toEqual(['ios/p12-opens', 'ios/p12-expiry', 'ios/cert-profile-pairing'])
  })

  it('skips the keystore checks when the keystore is local and a password or alias is stored', () => {
    expect(prescanChecksSplitWithStored({ ANDROID_KEYSTORE_FILE: 'flag', KEYSTORE_STORE_PASSWORD: 'stored' }))
      .toEqual(['android/keystore-opens', 'android/keystore-expiry'])
  })

  it('keeps the checks when the pair is entirely local or entirely stored', () => {
    expect(prescanChecksSplitWithStored({ BUILD_CERTIFICATE_BASE64: 'local-file', P12_PASSWORD: 'local-file' })).toEqual([])
    expect(prescanChecksSplitWithStored({ BUILD_CERTIFICATE_BASE64: 'stored', P12_PASSWORD: 'stored', ANDROID_KEYSTORE_FILE: 'stored', KEYSTORE_KEY_PASSWORD: 'stored' })).toEqual([])
  })
})

describe('credential source summary', () => {
  it('names the source of each key and never prints values', async () => {
    const result = await resolve({
      cli: { CAPGO_STORE_SUBMIT_REVIEW: 'true' },
      saved: LOCAL_IOS,
      lookup: { status: 'available', keys: STORED_IOS_KEYS },
    })
    const lines = formatCredentialSources({
      platform: 'ios',
      mode: result.decision.mode,
      sources: result.sources,
      reason: result.decision.reason,
      savedFilePath: '~/.capgo-credentials/credentials.json',
    })
    expect(lines[0]).toBe('✓ Using credentials (ios): Capgo stored')
    const text = lines.join('\n')
    expect(text).toContain('Capgo stored: APPLE_ISSUER_ID, APPLE_KEY_CONTENT')
    expect(text).toContain('command flags (override the stored values): CAPGO_STORE_SUBMIT_REVIEW')
    expect(text).toContain('saved file: ~/.capgo-credentials/credentials.json')
    expect(text).toContain('local saved file (only keys not stored on Capgo): CAPGO_IOS_SCHEME')
    for (const value of Object.values(LOCAL_IOS))
      expect(text).not.toContain(value)
  })

  it('names the local saved file when it is the source', () => {
    const lines = formatCredentialSources({
      platform: 'android',
      mode: 'local',
      sources: { KEYSTORE_KEY_ALIAS: 'local-file' },
      reason: 'no credentials stored on Capgo for this platform',
      savedFilePath: '.capgo-credentials.json',
    })
    expect(lines).toEqual([
      '✓ Using credentials (android): local saved file',
      '   why: no credentials stored on Capgo for this platform',
      '   saved file: .capgo-credentials.json',
      '   local saved file: KEYSTORE_KEY_ALIAS',
    ])
  })
})
