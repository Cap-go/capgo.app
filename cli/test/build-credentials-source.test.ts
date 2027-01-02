import type { StoredCredentialsLookup } from '../src/build/credentials-source'
import { describe, expect, it } from 'bun:test'
import { applyStoredLookup, decideCredentialsMode, formatCredentialSources, hasProvidedSigningCredentials, resolveCredentialLayers, splitStoredFallback } from '../src/build/credentials-source'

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

  it('falls back to the local saved file without app admin rights', async () => {
    const result = await resolve({ saved: LOCAL_IOS, lookup: { status: 'denied' } })
    expect(result.decision.mode).toBe('local')
    expect(result.decision.reason).toContain('app.update_settings')
    expect(result.credentials).toEqual(LOCAL_IOS)
    expect(Object.values(result.sources).every(source => source === 'local-file')).toBe(true)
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
})
