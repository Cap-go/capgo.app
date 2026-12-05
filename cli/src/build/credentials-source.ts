/**
 * Decides where `build request` takes its signing credentials from and merges them.
 *
 * Precedence, per key (highest first):
 *   1. command flags
 *   2. environment variables
 *   3. credentials stored on Capgo (`build credentials push`)
 *   4. the local saved file (`.capgo-credentials.json` or `~/.capgo-credentials/credentials.json`)
 *
 * Stored credentials are used automatically when the command gives no signing credential
 * (no signing flag, no signing env var), the app has stored credentials for the platform and
 * the API key may build with them (app admin). Otherwise the local file is used as before.
 * `useStoredCredentials: true` requires them; `useStoredCredentials: false` (CLI
 * `--use-local-credentials`) never uses them.
 *
 * Only key names are ever reported: never put credential values in a summary or log.
 */
import type { BuildCredentials } from '../schemas/build'

export type CredentialsPlatform = 'ios' | 'android'
export type CredentialSource = 'flag' | 'env' | 'stored' | 'local-file'
export type CredentialsMode = 'stored' | 'local'

const IOS_SIGNING_CREDENTIAL_KEYS = [
  'BUILD_CERTIFICATE_BASE64',
  'P12_PASSWORD',
  'APPLE_KEY_ID',
  'APPLE_ISSUER_ID',
  'APPLE_KEY_CONTENT',
  'APP_STORE_CONNECT_TEAM_ID',
  'FASTLANE_USER',
  'FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD',
  'APPLE_APP_ID',
  'CAPGO_IOS_PROVISIONING_MAP',
  'BUILD_PROVISION_PROFILE_BASE64',
] as const
const ANDROID_SIGNING_CREDENTIAL_KEYS = [
  'ANDROID_KEYSTORE_FILE',
  'KEYSTORE_KEY_ALIAS',
  'KEYSTORE_KEY_PASSWORD',
  'KEYSTORE_STORE_PASSWORD',
  'PLAY_CONFIG_JSON',
] as const

/**
 * Keys that sign or upload the app, per platform. Giving any of them for the build's platform
 * on the command opts out of the automatic stored lookup; the other platform's keys (CI
 * often exports both) do not.
 */
export const SIGNING_CREDENTIAL_KEYS: Readonly<Record<CredentialsPlatform, ReadonlySet<string>>> = {
  ios: new Set(IOS_SIGNING_CREDENTIAL_KEYS),
  android: new Set(ANDROID_SIGNING_CREDENTIAL_KEYS),
}

type CredentialRecord = Partial<BuildCredentials> | Record<string, string | undefined>

function definedKeys(record: CredentialRecord | null | undefined): string[] {
  if (!record)
    return []
  return Object.entries(record).filter(([, value]) => value !== undefined && value !== '').map(([key]) => key)
}

/** True when the command itself (flags or env) gives at least one signing credential for this platform. */
export function hasProvidedSigningCredentials(platform: CredentialsPlatform, cli: CredentialRecord | undefined, env: CredentialRecord | undefined): boolean {
  const signingKeys = SIGNING_CREDENTIAL_KEYS[platform]
  return [...definedKeys(cli), ...definedKeys(env)].some(key => signingKeys.has(key))
}

export type StoredCredentialsLookup
  = | { status: 'available', keys: string[] }
    | { status: 'none' }
    | { status: 'denied' }
    | { status: 'error', message: string }

export interface StoredCredentialsStatusEntry {
  platform: string
  configured: boolean
  summary?: { keys?: string[] }
}

export interface StoredCredentialsLookupDeps {
  /** Whether the API key has app.update_settings on the app (needed to build with stored credentials). */
  canUseStored: () => Promise<boolean>
  /** GET /build/credentials: which platforms have stored credentials and their key names. */
  getStatus: () => Promise<{ platforms: StoredCredentialsStatusEntry[] }>
}

/** Upper bound for the automatic lookup, so a slow API never blocks the local-file fallback. */
export const STORED_CREDENTIALS_LOOKUP_TIMEOUT_MS = 10_000

function withDeadline<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms)
  })
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer))
}

/** Never throws: a failed or slow lookup is reported as `error` so the build can fall back to the local file. */
export async function lookupStoredCredentials(
  platform: CredentialsPlatform,
  deps: StoredCredentialsLookupDeps,
  timeoutMs = STORED_CREDENTIALS_LOOKUP_TIMEOUT_MS,
): Promise<StoredCredentialsLookup> {
  const [permission, status] = await Promise.allSettled([
    withDeadline(deps.canUseStored(), timeoutMs, 'permission check'),
    withDeadline(deps.getStatus(), timeoutMs, 'stored credentials status'),
  ])
  if (permission.status === 'fulfilled' && permission.value === false)
    return { status: 'denied' }
  if (status.status === 'rejected')
    return { status: 'error', message: status.reason instanceof Error ? status.reason.message : String(status.reason) }
  const entry = status.value.platforms?.find(item => item.platform === platform)
  if (!entry?.configured)
    return { status: 'none' }
  if (permission.status === 'rejected')
    return { status: 'error', message: permission.reason instanceof Error ? permission.reason.message : String(permission.reason) }
  return { status: 'available', keys: [...(entry.summary?.keys ?? [])] }
}

export interface CredentialsModeDecision {
  mode: CredentialsMode
  /** Human-readable reason, without any value. */
  reason: string
  /** True when the stored lookup must run before the mode is known. */
  needsLookup: boolean
  /** Explicit --use-stored-credentials: a missing/forbidden stored set is an error, not a fallback. */
  required: boolean
}

/**
 * First step: decide whether stored credentials are wanted at all, before any network call.
 * `useStoredCredentials` is the tri-state from the flags: true = required, false = local only,
 * undefined = automatic.
 */
export function decideCredentialsMode(input: {
  useStoredCredentials?: boolean
  providedSigning: boolean
}): CredentialsModeDecision {
  if (input.useStoredCredentials === false)
    return { mode: 'local', reason: 'local credentials requested', needsLookup: false, required: false }
  if (input.useStoredCredentials === true)
    return { mode: 'stored', reason: '--use-stored-credentials', needsLookup: true, required: true }
  if (input.providedSigning)
    return { mode: 'local', reason: 'signing credentials given by flags or env vars', needsLookup: false, required: false }
  return { mode: 'stored', reason: 'no signing credentials given by flags or env vars', needsLookup: true, required: false }
}

/** Second step, after the lookup: the automatic mode falls back to the local file when stored ones cannot be used. */
export function applyStoredLookup(decision: CredentialsModeDecision, lookup: StoredCredentialsLookup | undefined): CredentialsModeDecision {
  if (!decision.needsLookup || decision.required)
    return decision
  if (lookup?.status === 'available')
    return decision
  const why = lookup?.status === 'denied'
    ? 'this API key lacks app admin rights (app.update_settings) to build with the credentials stored on Capgo'
    : lookup?.status === 'none'
      ? 'no credentials stored on Capgo for this platform'
      : `could not check the credentials stored on Capgo${lookup?.status === 'error' ? ` (${lookup.message})` : ''}`
  return { mode: 'local', reason: why, needsLookup: false, required: false }
}

export interface ResolvedCredentials {
  /** Credentials the CLI sends. In stored mode Capgo merges the stored set under them. */
  credentials: Record<string, string>
  /** Where each key comes from, stored keys included. Key names only. */
  sources: Record<string, CredentialSource>
}

/**
 * Merge the credential layers for the chosen mode.
 * - local:  local file < env < flags (the historical behavior)
 * - stored: local file (only keys Capgo does not store) < stored < env < flags.
 *           `storedKeys` null means unknown: the local file is then not used at all.
 *           request.ts sends the local-file keys as `fallback_credentials` (see splitStoredFallback),
 *           which Capgo merges under the stored set, so a stale `storedKeys` snapshot never lets
 *           the file shadow a key stored after the lookup.
 */
export function resolveCredentialLayers(input: {
  platform: CredentialsPlatform
  mode: CredentialsMode
  cli?: CredentialRecord
  env?: CredentialRecord
  saved?: CredentialRecord | null
  storedKeys?: string[] | null
}): ResolvedCredentials {
  const credentials: Record<string, string> = {}
  const sources: Record<string, CredentialSource> = {}
  const put = (record: CredentialRecord | null | undefined, source: CredentialSource, allow: (key: string) => boolean = () => true) => {
    if (!record)
      return
    for (const [key, value] of Object.entries(record)) {
      // Keep '' values: a saved empty CAPGO_IOS_XCODE_VERSION means "any machine".
      if (value === undefined || !allow(key))
        continue
      credentials[key] = String(value)
      sources[key] = source
    }
  }

  const storedKeys = input.mode === 'stored' ? new Set(input.storedKeys ?? []) : new Set<string>()
  if (input.mode === 'local') {
    put(input.saved, 'local-file')
  }
  else if (input.storedKeys) {
    put(input.saved, 'local-file', key => !storedKeys.has(key))
  }
  for (const key of storedKeys)
    sources[key] = 'stored'
  put(input.env, 'env')
  put(input.cli, 'flag')

  // Android: one password given for both key and store (unless the other one is stored on Capgo).
  if (input.platform === 'android') {
    const hasKey = credentials.KEYSTORE_KEY_PASSWORD !== undefined
    const hasStore = credentials.KEYSTORE_STORE_PASSWORD !== undefined
    if (hasKey && !hasStore && !storedKeys.has('KEYSTORE_STORE_PASSWORD')) {
      credentials.KEYSTORE_STORE_PASSWORD = credentials.KEYSTORE_KEY_PASSWORD
      sources.KEYSTORE_STORE_PASSWORD = sources.KEYSTORE_KEY_PASSWORD
    }
    else if (!hasKey && hasStore && !storedKeys.has('KEYSTORE_KEY_PASSWORD')) {
      credentials.KEYSTORE_KEY_PASSWORD = credentials.KEYSTORE_STORE_PASSWORD
      sources.KEYSTORE_KEY_PASSWORD = sources.KEYSTORE_STORE_PASSWORD
    }
  }
  return { credentials, sources }
}

/**
 * Prescan checks that need a secret pair (file + password) that is split between the
 * CLI and Capgo: the local part alone would fail them, so let Capgo validate the merged set.
 */
export function prescanChecksSplitWithStored(sources: Record<string, CredentialSource>): string[] {
  const sentLocally = (key: string) => sources[key] !== undefined && sources[key] !== 'stored'
  const stored = (key: string) => sources[key] === 'stored'
  const skip: string[] = []
  if (sentLocally('BUILD_CERTIFICATE_BASE64') && stored('P12_PASSWORD'))
    skip.push('ios/p12-opens', 'ios/p12-expiry', 'ios/cert-profile-pairing')
  if (sentLocally('ANDROID_KEYSTORE_FILE') && ['KEYSTORE_KEY_ALIAS', 'KEYSTORE_KEY_PASSWORD', 'KEYSTORE_STORE_PASSWORD'].some(stored))
    skip.push('android/keystore-opens', 'android/keystore-expiry')
  return skip
}

/**
 * Stored mode: split the merged set into what overrides the stored credentials (flags, env,
 * project-derived values) and the local saved file values Capgo merges UNDER the stored set
 * (`fallback_credentials`), so a key stored after the CLI's lookup still wins.
 */
export function splitStoredFallback(
  credentials: Record<string, string | undefined>,
  sources: Record<string, CredentialSource>,
): { sent: Record<string, string>, fallback: Record<string, string> } {
  const sent: Record<string, string> = {}
  const fallback: Record<string, string> = {}
  for (const [key, value] of Object.entries(credentials)) {
    if (value === undefined)
      continue
    if (sources[key] === 'local-file')
      fallback[key] = value
    else
      sent[key] = value
  }
  return { sent, fallback }
}

const SOURCE_LABELS: Record<CredentialSource, string> = {
  'flag': 'command flags',
  'env': 'env vars',
  'stored': 'Capgo stored',
  'local-file': 'local saved file',
}

/**
 * Lines telling the user which source each credential came from (key names only, never values).
 * Example: "Using credentials (ios): Capgo stored", then "  command flags: P12_PASSWORD".
 */
export function formatCredentialSources(input: {
  platform: CredentialsPlatform
  mode: CredentialsMode
  sources: Record<string, CredentialSource>
  reason?: string
  savedFilePath?: string
}): string[] {
  const byKind: Record<CredentialSource, string[]> = { 'flag': [], 'env': [], 'stored': [], 'local-file': [] }
  for (const [key, source] of Object.entries(input.sources))
    byKind[source].push(key)
  for (const keys of Object.values(byKind))
    keys.sort((a, b) => a.localeCompare(b))

  const primary: CredentialSource[] = input.mode === 'stored'
    ? ['stored']
    : byKind['local-file'].length > 0 ? ['local-file'] : (['env', 'flag'] as CredentialSource[]).filter(kind => byKind[kind].length > 0)
  const head = primary.length > 0 ? primary.map(kind => SOURCE_LABELS[kind]).join(' + ') : 'none'
  const lines = [`✓ Using credentials (${input.platform}): ${head}`]
  if (input.reason)
    lines.push(`   why: ${input.reason}`)
  if (input.savedFilePath && byKind['local-file'].length > 0)
    lines.push(`   saved file: ${input.savedFilePath}`)
  const order: CredentialSource[] = ['flag', 'env', 'stored', 'local-file']
  for (const kind of order) {
    if (byKind[kind].length === 0)
      continue
    const suffix = input.mode === 'stored' && kind === 'local-file'
      ? ' (only keys not stored on Capgo)'
      : input.mode === 'stored' && (kind === 'flag' || kind === 'env')
        ? ' (override the stored values)'
        : ''
    lines.push(`   ${SOURCE_LABELS[kind]}${suffix}: ${byKind[kind].join(', ')}`)
  }
  return lines
}
