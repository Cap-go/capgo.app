/**
 * Server-side stored build credentials (Capgo API /build/credentials).
 *
 * `build credentials push` reads the locally saved credentials for one app/platform
 * and stores them encrypted on Capgo, so builds (CLI `build request`, automatically when no signing
 * credential is given on the command, or the hosted MCP) can use them without sending secrets each time. Only key names and
 * non-secret facts are ever printed.
 */
import { join } from 'node:path'
import process, { stdin } from 'node:process'
import { confirm, isCancel, log } from '@clack/prompts'
import { buildCliRequestHeaders } from '../analytics/cli-headers'
import { CliUserError } from '../shared/cli-user-error'
import { createCapgoClient, findSavedKey, findSavedKeySilent, formatError, getConfig } from '../utils'
import { getBuilderAppId } from './app-id'
import { getSavedCredentials } from './credentials'
import { detectIosBundleIds } from './onboarding/bundle-id-detector'
import { findSignableTargets, readPbxproj } from './pbxproj-parser'
import { getPlatformDirFromCapacitorConfig } from './platform-paths'

export type RemoteCredentialsPlatform = 'ios' | 'android'
export type RemoteCredentialsMode = 'replace' | 'merge'
export type RemoteIosDistribution = 'app_store' | 'ad_hoc'

export interface RemoteCredentialsBaseOptions {
  apikey?: string
  apiHost?: string
  platform?: string
}

export interface PushRemoteCredentialsOptions extends RemoteCredentialsBaseOptions {
  mode?: string
  local?: boolean
  global?: boolean
}

export interface DeleteRemoteCredentialsOptions extends RemoteCredentialsBaseOptions {
  yes?: boolean
}

export interface SetupRemoteSigningOptions extends RemoteCredentialsBaseOptions {
  distribution?: string
  bundleId?: string
}

export interface RemoteIosApp {
  id: string
  name: string
  bundleId: string
  sku: string
}

export interface RemoteIosAppsResult {
  app_id: string
  apps: RemoteIosApp[]
  bundle_ids: string[]
}

export interface RemoteIosSigningResult {
  app_id: string
  distribution: RemoteIosDistribution
  team_id: string
  certificate: { id: string, created: boolean, expires_at?: string }
  profiles: Array<{ bundle_id: string, name: string, type: 'IOS_APP_ADHOC' | 'IOS_APP_STORE', expires_at: string, device_count: number }>
  registered_devices: number
  failed_devices: Array<{ udid: string, name: string, error: string }>
}

export interface RemoteAndroidSigningResult {
  app_id: string
  created: boolean
  alias: string | null
  sha256: string | null
}

export interface RemoteIosCredentialsInfo {
  configured: boolean
  hasAscApiKey: boolean
  ready: boolean
  keys: string[]
  missing: string[]
  provisioningBundleIds: string[]
  iosDistribution?: string
  teamId?: string
  updatedAt?: string
}

export interface RemoteCredentialsSummary {
  platform: RemoteCredentialsPlatform
  keys: string[]
  missing: string[]
  ios_distribution?: string
  app_store_connect_team_id?: string
  ios_upload_auth?: string
  provisioning_profiles?: Array<{ bundle_id: string, name: string, expires_at: string | null }>
  play_store_upload?: boolean
  custom_build_env_keys?: string[]
}

export interface RemoteCredentialsStatus {
  app_id: string
  platforms: Array<{ platform: RemoteCredentialsPlatform, configured: boolean, created_at?: string, updated_at?: string, summary?: RemoteCredentialsSummary }>
}

export function parseRemotePlatform(value: string | undefined, required = true): RemoteCredentialsPlatform | undefined {
  if (value === undefined || value === '') {
    if (required)
      throw new CliUserError('--platform is required (ios or android)')
    return undefined
  }
  const normalized = value.trim().toLowerCase()
  if (normalized !== 'ios' && normalized !== 'android')
    throw new CliUserError('--platform must be ios or android')
  return normalized
}

export function parseRemoteMode(value: string | undefined): RemoteCredentialsMode {
  if (value === undefined || value === '')
    return 'replace'
  if (value !== 'replace' && value !== 'merge')
    throw new CliUserError('--mode must be replace or merge')
  return value
}

/** Drops undefined/non-string values from the saved credentials before upload. */
export function toRemoteCredentialsPayload(saved: Record<string, unknown>): Record<string, string> {
  const payload: Record<string, string> = {}
  for (const [key, value] of Object.entries(saved)) {
    if (typeof value === 'string' && value !== '')
      payload[key] = value
  }
  return payload
}

async function resolveAppId(appIdArg: string | undefined): Promise<string> {
  let extConfig: Awaited<ReturnType<typeof getConfig>> | undefined
  try {
    extConfig = await getConfig(true)
  }
  catch {
    // Not in a Capacitor project: the app id must be passed explicitly.
  }
  const appId = getBuilderAppId(appIdArg, extConfig?.config, 'native')
  if (!appId)
    throw new CliUserError('App ID is required: pass it as an argument or run from a Capacitor project')
  return appId
}

async function callCredentialsApi<T>(options: RemoteCredentialsBaseOptions, method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const apikey = options.apikey || findSavedKey(true)
  const client = await createCapgoClient(apikey, options.apiHost, true, signal)
  const response = await fetch(`${client.apiHost}${path}`, {
    method,
    headers: buildCliRequestHeaders({ 'authorization': client.apikey, 'content-type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = text ? JSON.parse(text) : {}
  }
  catch {
    parsed = { message: text.slice(0, 500) }
  }
  if (!response.ok) {
    const error = parsed as { error?: string, message?: string }
    throw new CliUserError(`Capgo API ${response.status}${error.error ? ` ${error.error}` : ''}: ${error.message ?? 'request failed'}`)
  }
  return parsed as T
}

/**
 * Quiet GET /build/credentials for one app (no logging): used by `build request` to decide
 * whether the stored credentials can be used. Throws on any API error or when `signal` aborts.
 */
export async function fetchRemoteCredentialsStatus(appId: string, options: RemoteCredentialsBaseOptions, signal?: AbortSignal): Promise<RemoteCredentialsStatus> {
  return callCredentialsApi<RemoteCredentialsStatus>(options, 'GET', `/build/credentials?app_id=${encodeURIComponent(appId)}`, undefined, signal)
}

function isProfileExpired(expiresAt: string | null | undefined, nowMs: number): boolean {
  if (!expiresAt)
    return false
  const parsed = Date.parse(expiresAt)
  return !Number.isNaN(parsed) && parsed <= nowMs
}

function normalizeTargetBundleIds(targetBundleIds?: string | string[]): string[] {
  if (!targetBundleIds)
    return []
  const list = Array.isArray(targetBundleIds) ? targetBundleIds : [targetBundleIds]
  return [...new Set(list.map(id => id.trim()).filter(Boolean))]
}

const IOS_BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$/

function isValidIosBundleId(value: string | undefined): value is string {
  return Boolean(value && IOS_BUNDLE_ID_RE.test(value))
}

/**
 * Discovers every signable iOS target bundle ID (main app + extensions) from the Xcode project,
 * ensuring `primaryBundleId` is first when provided. Unresolved Xcode build-setting references
 * such as `$(PRODUCT_NAME:rfc1034identifier)` are excluded so invalid IDs are never sent to Apple/Capgo.
 */
export function detectProjectIosSignableBundleIds(cwd: string, iosDir = 'ios', primaryBundleId?: string): string[] {
  const ids = new Set<string>()
  const primary = primaryBundleId?.trim()
  if (isValidIosBundleId(primary))
    ids.add(primary)
  const pbx = readPbxproj(join(cwd, iosDir)) ?? readPbxproj(cwd)
  if (pbx) {
    for (const target of findSignableTargets(pbx)) {
      const candidate = target.bundleId?.trim()
      if (isValidIosBundleId(candidate))
        ids.add(candidate)
    }
  }
  return [...ids]
}

/**
 * Inspects a GET /build/credentials response for iOS: whether an App Store Connect
 * API key is saved on Capgo, which bundle IDs have non-expired stored provisioning profiles,
 * and whether signing is already complete for `targetBundleIds`.
 */
export function inspectRemoteIosCredentials(
  status: RemoteCredentialsStatus,
  targetBundleIds?: string | string[],
  nowMs = Date.now(),
): RemoteIosCredentialsInfo {
  const entry = status.platforms.find(item => item.platform === 'ios')
  if (!entry?.configured) {
    return { configured: false, hasAscApiKey: false, ready: false, keys: [], missing: [], provisioningBundleIds: [] }
  }
  const keys = [...(entry.summary?.keys ?? [])]
  const missing = [...(entry.summary?.missing ?? [])]
  const hasAscApiKey = entry.summary?.ios_upload_auth === 'app_store_connect_api_key'
    || (keys.includes('APPLE_KEY_ID') && keys.includes('APPLE_ISSUER_ID') && keys.includes('APPLE_KEY_CONTENT'))
  const hasProfileSummary = Array.isArray(entry.summary?.provisioning_profiles)
  const provisioningBundleIds = (entry.summary?.provisioning_profiles ?? [])
    .filter(profile => !isProfileExpired(profile.expires_at, nowMs))
    .map(profile => profile.bundle_id)
    .filter(Boolean)
  const targets = normalizeTargetBundleIds(targetBundleIds)
  const profilesCoverTargets = targets.length === 0
    ? (!hasProfileSummary || (entry.summary?.provisioning_profiles?.every(p => !isProfileExpired(p.expires_at, nowMs)) ?? true))
    : hasProfileSummary
      ? targets.every(id => provisioningBundleIds.includes(id))
      : !hasAscApiKey
  const ready = missing.length === 0 && profilesCoverTargets
  if (!ready && missing.length === 0)
    missing.push('CAPGO_IOS_PROVISIONING_MAP')
  return {
    configured: true,
    hasAscApiKey,
    ready,
    keys,
    missing,
    provisioningBundleIds,
    iosDistribution: entry.summary?.ios_distribution,
    teamId: entry.summary?.app_store_connect_team_id,
    updatedAt: entry.updated_at,
  }
}

/**
 * Returns true when Capgo has a saved App Store Connect API key that should run
 * server-side signing setup before building `targetBundleIds` (either credentials are
 * incomplete or stored non-expired provisioning profiles do not cover every target).
 */
export function needsRemoteProfileSetup(
  info: Pick<RemoteIosCredentialsInfo, 'ready' | 'hasAscApiKey' | 'provisioningBundleIds'> | null | undefined,
  targetBundleIds: string | string[] | undefined,
): boolean {
  if (!info?.hasAscApiKey)
    return false
  if (!info.ready)
    return true
  const targets = normalizeTargetBundleIds(targetBundleIds)
  if (targets.length === 0)
    return false
  return targets.some(id => !info.provisioningBundleIds.includes(id))
}

/**
 * Best-effort quiet lookup of Capgo stored iOS credentials for onboarding.
 * Returns null if none are usable, if no API key is available, or on any error/timeout.
 * Propagates minimum-CLI-version refusals so outdated CLIs still refuse to continue.
 */
export async function lookupRemoteIosCredentials(
  appId: string,
  options: RemoteCredentialsBaseOptions,
  timeoutMs = 5_000,
  targetBundleIds?: string | string[],
): Promise<RemoteIosCredentialsInfo | null> {
  const key = options.apikey || findSavedKeySilent()
  if (!key)
    return null
  try {
    const status = await fetchRemoteCredentialsStatus(appId, { ...options, apikey: key }, AbortSignal.timeout(timeoutMs))
    const info = inspectRemoteIosCredentials(status, targetBundleIds)
    return (info.hasAscApiKey || info.ready) ? info : null
  }
  catch (err) {
    if (err instanceof CliUserError && typeof err.context?.minCliVersion === 'string')
      throw err
    return null
  }
}

export function parseRemoteIosDistribution(value: string | undefined): RemoteIosDistribution {
  if (value === undefined || value === '')
    return 'app_store'
  const normalized = value.trim().toLowerCase()
  if (normalized !== 'app_store' && normalized !== 'ad_hoc')
    throw new CliUserError('--distribution must be app_store or ad_hoc')
  return normalized
}

/**
 * Lists App Store Connect apps and registered bundle IDs using the App Store Connect API key
 * stored encrypted on Capgo (GET /build/ios/apps). Secrets never leave Capgo.
 */
export async function fetchRemoteIosApps(
  appId: string,
  options: RemoteCredentialsBaseOptions,
  signal?: AbortSignal,
): Promise<RemoteIosAppsResult> {
  return callCredentialsApi<RemoteIosAppsResult>(
    options,
    'GET',
    `/build/ios/apps?app_id=${encodeURIComponent(appId)}`,
    undefined,
    signal,
  )
}

/**
 * Triggers server-side iOS signing setup (POST /build/ios/signing) using the App Store
 * Connect API key already stored encrypted on Capgo. Secrets never leave Capgo.
 */
export async function setupRemoteIosSigning(
  appId: string,
  options: RemoteCredentialsBaseOptions & { distribution?: RemoteIosDistribution, bundleId?: string, bundleIds?: string[] },
  signal?: AbortSignal,
): Promise<RemoteIosSigningResult> {
  const targets = normalizeTargetBundleIds(
    options.bundleIds?.length
      ? [options.bundleId ?? '', ...options.bundleIds]
      : options.bundleId,
  )
  const primaryBundleId = options.bundleId?.trim() || targets[0]
  const body: Record<string, unknown> = {
    app_id: appId,
    distribution: options.distribution ?? 'app_store',
  }
  if (primaryBundleId)
    body.bundle_id = primaryBundleId
  if (targets.length > 1)
    body.bundle_ids = targets
  let result = await callCredentialsApi<RemoteIosSigningResult>(options, 'POST', '/build/ios/signing', body, signal)
  // Backward compatibility with servers that only honor single `bundle_id`: ensure any
  // remaining signable targets (app extensions) are provisioned too.
  if (targets.length > 1) {
    const covered = new Set(result.profiles.map(p => p.bundle_id))
    for (const targetId of targets) {
      if (covered.has(targetId))
        continue
      const next = await callCredentialsApi<RemoteIosSigningResult>(options, 'POST', '/build/ios/signing', {
        app_id: appId,
        distribution: options.distribution ?? 'app_store',
        bundle_id: targetId,
      }, signal)
      for (const profile of next.profiles)
        covered.add(profile.bundle_id)
      result = { ...next, certificate: { ...next.certificate, created: result.certificate.created || next.certificate.created } }
    }
  }
  return result
}

/**
 * Triggers server-side Android keystore generation (POST /build/android/signing).
 */
export async function setupRemoteAndroidSigning(
  appId: string,
  options: RemoteCredentialsBaseOptions,
  signal?: AbortSignal,
): Promise<RemoteAndroidSigningResult> {
  return callCredentialsApi<RemoteAndroidSigningResult>(options, 'POST', '/build/android/signing', { app_id: appId }, signal)
}

function logSummary(summary: RemoteCredentialsSummary | undefined) {
  if (!summary)
    return
  log.info(`Keys: ${summary.keys.join(', ') || '(none)'}`)
  if (summary.ios_distribution)
    log.info(`iOS distribution: ${summary.ios_distribution}`)
  if (summary.app_store_connect_team_id)
    log.info(`Team ID: ${summary.app_store_connect_team_id}`)
  if (summary.ios_upload_auth)
    log.info(`TestFlight upload auth: ${summary.ios_upload_auth}`)
  for (const profile of summary.provisioning_profiles ?? [])
    log.info(`Provisioning profile: ${profile.bundle_id} (${profile.name})${profile.expires_at ? `, expires ${profile.expires_at}` : ''}`)
  if (summary.play_store_upload !== undefined)
    log.info(`Play Store upload: ${summary.play_store_upload ? 'configured' : 'not configured'}`)
  if (summary.missing.length > 0) {
    log.warn('Still missing for a build with default options:')
    for (const item of summary.missing)
      log.warn(`  • ${item}`)
  }
  else {
    log.success('Ready to build with these stored credentials.')
  }
}

export async function pushRemoteCredentials(appIdArg: string | undefined, options: PushRemoteCredentialsOptions) {
  const platform = parseRemotePlatform(options.platform)!
  const mode = parseRemoteMode(options.mode)
  if (options.local && options.global)
    throw new CliUserError('Use either --local or --global, not both')
  const appId = await resolveAppId(appIdArg)
  const location = options.local ? true : options.global ? false : undefined
  const saved = await getSavedCredentials(appId, platform, location)
  const credentials = toRemoteCredentialsPayload((saved ?? {}) as Record<string, unknown>)
  if (Object.keys(credentials).length === 0) {
    throw new CliUserError(`No saved ${platform} credentials for ${appId}. Save them first: npx @capgo/cli@latest build credentials save --appId ${appId} --platform ${platform}`)
  }
  const result = await callCredentialsApi<{ summary: RemoteCredentialsSummary, updated_at: string }>(options, 'PUT', '/build/credentials', {
    app_id: appId,
    platform,
    mode,
    credentials,
  })
  log.success(`Stored ${platform} build credentials for ${appId} on Capgo (encrypted, mode: ${mode}).`)
  logSummary(result.summary)
  return result
}

export async function getRemoteCredentialsStatus(appIdArg: string | undefined, options: RemoteCredentialsBaseOptions) {
  const appId = await resolveAppId(appIdArg)
  const platformFilter = parseRemotePlatform(options.platform, false)
  const status = await callCredentialsApi<RemoteCredentialsStatus>(options, 'GET', `/build/credentials?app_id=${encodeURIComponent(appId)}`)
  for (const entry of status.platforms) {
    if (platformFilter && entry.platform !== platformFilter)
      continue
    if (!entry.configured) {
      log.info(`${entry.platform}: no stored credentials`)
      continue
    }
    log.info(`${entry.platform}: stored (updated ${entry.updated_at})`)
    logSummary(entry.summary)
  }
  return status
}

export async function deleteRemoteCredentials(appIdArg: string | undefined, options: DeleteRemoteCredentialsOptions) {
  const platform = parseRemotePlatform(options.platform)!
  const appId = await resolveAppId(appIdArg)
  if (!options.yes) {
    if (!stdin.isTTY)
      throw new CliUserError('Refusing to delete without confirmation in non-interactive mode; pass --yes')
    const confirmed = await confirm({ message: `Delete the ${platform} build credentials stored on Capgo for ${appId}?` })
    if (isCancel(confirmed) || !confirmed) {
      log.info('Cancelled.')
      return null
    }
  }
  const result = await callCredentialsApi<{ deleted: boolean }>(options, 'DELETE', '/build/credentials', { app_id: appId, platform })
  log.success(`Deleted the ${platform} build credentials stored on Capgo for ${appId}.`)
  return result
}

export async function setupRemoteSigning(appIdArg: string | undefined, options: SetupRemoteSigningOptions) {
  const platform = parseRemotePlatform(options.platform)!
  const appId = await resolveAppId(appIdArg)
  if (platform === 'android') {
    const result = await setupRemoteAndroidSigning(appId, options)
    log.success(result.created
      ? `Generated Android signing keystore for ${appId} on Capgo (alias: ${result.alias ?? 'capgo'}).`
      : `Android signing keystore already configured for ${appId} on Capgo (alias: ${result.alias ?? 'unknown'}).`)
    if (result.sha256)
      log.info(`SHA-256: ${result.sha256}`)
    return result
  }

  const distribution = parseRemoteIosDistribution(options.distribution)
  let bundleId = options.bundleId?.trim() || undefined
  let bundleIds: string[] | undefined
  if (!bundleId) {
    try {
      const extConfig = await getConfig(true)
      const iosDir = getPlatformDirFromCapacitorConfig(extConfig?.config, 'ios')
      const detected = detectIosBundleIds({
        cwd: process.cwd(),
        iosDir,
        capacitorAppId: extConfig?.config?.appId || appId,
      })
      bundleId = detected.recommended.value || undefined
      const signable = detectProjectIosSignableBundleIds(process.cwd(), iosDir, bundleId)
      if (signable.length > 0)
        bundleIds = signable
    }
    catch {
      // Not in a Capacitor project; let the backend default to app_id.
    }
  }
  const result = await setupRemoteIosSigning(appId, { ...options, distribution, bundleId, bundleIds })
  log.success(`iOS signing (${result.distribution}) is ready for ${appId} on Capgo.`)
  log.info(`Certificate: ${result.certificate.created ? 'created' : 'reused'} (${result.certificate.id})${result.team_id ? `, Team ID: ${result.team_id}` : ''}`)
  for (const profile of result.profiles)
    log.info(`Provisioning profile: ${profile.bundle_id} (${profile.name}), expires ${profile.expires_at}`)
  log.info('Build anytime with: npx @capgo/cli@latest build request --platform ios')
  return result
}

function runCommand<A extends unknown[]>(fn: (...args: A) => Promise<unknown>) {
  return async (...args: A) => {
    try {
      await fn(...args)
    }
    catch (error) {
      log.error(formatError(error))
      process.exitCode = 1
    }
  }
}

export const pushRemoteCredentialsCommand = runCommand(pushRemoteCredentials)
export const remoteCredentialsStatusCommand = runCommand(getRemoteCredentialsStatus)
export const deleteRemoteCredentialsCommand = runCommand(deleteRemoteCredentials)
export const setupRemoteSigningCommand = runCommand(setupRemoteSigning)
