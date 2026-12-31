import type { Context } from 'hono'
import type { BuildPlatform } from '../../utils/build_credentials_validation.ts'
import type { Database, Json } from '../../utils/supabase.types.ts'
import { BuildCredentialsValidationError, mergeStoredCredentialsForBuild, parseCredentialRecord } from '../../utils/build_credentials_validation.ts'
import { notifyCocoaPodsDeprecation } from '../../utils/cocoapods_deprecation.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import { cloudlog, cloudlogErr, serializeError } from '../../utils/logging.ts'
import type { PgClient } from '../../utils/pg.ts'
import { closeClient, getPgClient, withPgTransaction } from '../../utils/pg.ts'
import { apikeyPrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { getPublicApiUrl } from '../../utils/publicApiUrl.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { sendEventToTracking } from '../../utils/tracking.ts'
import { backgroundTask, getEnv } from '../../utils/utils.ts'
import { appByAppId } from '../../utils/shared_queries/lookups.ts'
import { checkOrgBuildTimeActionAllowed, insertBuildRequest, insertTrialBuildRequest, lockOrgForUpdate, lockUserForUpdate } from '../queries.generated.ts'
import { assertNativeBuildConcurrencyAvailable, getPlansUpgradeUrl } from './concurrency.ts'
import { loadStoredBuildCredentials } from './credentials.ts'
import { resolveOrgNativeBuildQueuePriority } from './queue_priority.ts'
import { ensureStoredCredentialsPermission } from './stored_credentials_access.ts'

export interface RequestBuildBody {
  app_id: string
  platform: 'ios' | 'android'
  build_mode?: 'release' | 'debug'
  build_config?: Json
  /** @deprecated Use build_credentials instead. Rejected at runtime. */
  credentials?: Record<string, string>
  build_options?: Record<string, unknown>
  build_credentials?: Record<string, string>
  /** When false, builder must skip compilation cache restore. Omit or true = default enabled. */
  cache_enabled?: boolean
  /** Custom cache namespace for compilation cache restore/save (e.g. rc, prod). */
  cache_key?: string
  /** iOS dependency manager detected by the CLI. Stored for build analytics only. */
  ios_dependency_manager?: IosDependencyManager
  /**
   * When true, merge the app's stored credentials (PUT /build/credentials) under
   * build_credentials / build_options and validate the result server-side.
   * Default false: legacy behaviour, request credentials forwarded unvalidated.
   */
  use_stored_credentials?: boolean
  /** With use_stored_credentials: false drops PLAY_CONFIG_JSON (CLI --no-playstore-upload). */
  playstore_upload?: boolean
  /**
   * With use_stored_credentials: values merged UNDER the stored set (CLI local saved file),
   * so they only fill keys Capgo does not store. Ignored otherwise.
   */
  fallback_credentials?: Record<string, string>
  /**
   * Trial build: a free first build without signing credentials (Android debug APK, unsigned iOS).
   * The backend sets the build options that matter itself and limits how many an app and an org get.
   */
  trial?: boolean
}

type IosDependencyManager = 'cocoapods' | 'spm'

const IOS_DEPENDENCY_MANAGERS: readonly IosDependencyManager[] = ['cocoapods', 'spm']

/** Unknown or non-iOS values are dropped instead of rejected: this field is analytics-only. */
function normalizeIosDependencyManager(platform: string, value: unknown): IosDependencyManager | null {
  if (platform !== 'ios' || typeof value !== 'string')
    return null
  return IOS_DEPENDENCY_MANAGERS.find(manager => manager === value) ?? null
}

export interface RequestBuildResponse {
  build_request_id: string
  job_id: string
  upload_session_key: string
  upload_path: string
  upload_url: string // This will be the Capgo proxy URL, not the builder URL directly
  upload_expires_at: string
  status: string
  /** Plan base queue priority sent to the builder (higher starts sooner). */
  queue_priority: number
  /** Derived tier label for CLI and console copy. */
  queue_priority_tier: 'standard' | 'elevated' | 'high' | 'highest'
  upgrade_url: string
}

interface BuilderJobResponse {
  jobId: string
  uploadUrl: string
  status: string
}

interface ValidBuildRequestBody {
  app_id: string
  platform: 'ios' | 'android'
  build_mode: 'release' | 'debug'
  build_config: Json
  build_options: Record<string, unknown>
  build_credentials: Record<string, string>
  cache_enabled?: boolean
  cache_key?: string
  ios_dependency_manager: IosDependencyManager | null
  use_stored_credentials: boolean
  playstore_upload?: boolean
  fallback_credentials: Record<string, string>
  trial: boolean
}

/** Trial builds an app gets per platform, failed ones included, until one succeeds. */
const TRIAL_MAX_ATTEMPTS = 3
/** Apps of one org that can have trial builds. */
const TRIAL_MAX_ORG_APPS = 3
/** Apps one user can request trial builds on, across every org. A new org does not reset it. */
const TRIAL_MAX_USER_APPS = 3

/** Build options a trial build may take from the request: where the project is, never what is signed or published. */
const TRIAL_REQUEST_OPTIONS = [
  'cliVersion',
  'iosScheme',
  'iosTarget',
  'iosSourceDir',
  'iosAppDir',
  'iosProjectDir',
  'iosXcodeVersion',
  'iosMacosVersion',
  'androidSourceDir',
  'androidAppDir',
  'androidProjectDir',
  'androidFlavor',
] as const

/**
 * The build options of a trial build. Everything that decides signing, store upload and
 * output is set here, so a request cannot turn a free trial into a signed or published build.
 */
export function trialBuildOptions(platform: 'ios' | 'android', requested: Record<string, unknown>, buildMode: 'release' | 'debug'): Record<string, unknown> {
  const options: Record<string, unknown> = {}
  for (const key of TRIAL_REQUEST_OPTIONS) {
    if (typeof requested[key] === 'string')
      options[key] = requested[key]
  }
  return {
    ...options,
    platform,
    buildMode,
    ...(platform === 'ios' ? { iosDistribution: 'unsigned' } : {}),
    outputUploadEnabled: true,
    outputRetentionSeconds: 0,
    skipBuildNumberBump: true,
    skipMarketingVersionBump: true,
    submitToStoreReview: false,
  }
}

function throwBuilderUnavailable(message: string, moreInfo: Record<string, unknown> = {}, cause?: unknown): never {
  throw quickError(503, 'service_unavailable', message, moreInfo, cause, { alert: false })
}

/**
 * cliVersion sent when build_options has none. The builder requires it (a minimum-version gate on
 * the archive format) and only the CLI's own `build request` sets it; archives uploaded through the
 * hosted MCP or the API come from `build zip`, which first shipped in @capgo/cli 8.97.3.
 */
export const BUILD_ZIP_MIN_CLI_VERSION = '8.97.3'

/**
 * Construct the JSON body forwarded to the builder's POST /jobs endpoint.
 * Extracted for testability — the handler calls this, and unit tests assert the shape.
 */
export function buildBuilderPayload(input: {
  orgId: string
  actorUserId: string
  appId: string
  uploadPath: string
  platform: string
  buildOptions: Record<string, unknown>
  buildCredentials: Record<string, string>
  cacheEnabled?: boolean
  cacheKey?: string
  priority: number
}) {
  const buildOptions = { ...input.buildOptions }
  delete buildOptions.timeoutSeconds
  if (typeof buildOptions.cliVersion !== 'string' || !buildOptions.cliVersion.trim())
    buildOptions.cliVersion = BUILD_ZIP_MIN_CLI_VERSION

  const trimmedCacheKey = input.cacheKey?.trim()

  return {
    // userId carries the org_id (anonymized owner) — kept for backwards compat.
    userId: input.orgId,
    priority: input.priority,
    // actorUserId is the human user who triggered the build (apikey.user_id). The builder
    // uses it as the PostHog distinct_id so its build events join this same person.
    actorUserId: input.actorUserId,
    // appId keys Capacitor compilation cache in the builder when cache is enabled.
    appId: input.appId,
    artifactKey: input.uploadPath,
    fastlane: { lane: input.platform },
    buildOptions,
    buildCredentials: input.buildCredentials,
    ...(input.cacheEnabled === false ? { cache_enabled: false } : {}),
    ...(trimmedCacheKey
      ? {
          cache_key: trimmedCacheKey,
          // Builder compatibility: accept cache_key (PR #190) and legacy cache_fingerprint_extra.
          cache_fingerprint_extra: trimmedCacheKey,
        }
      : {}),
  }
}

/** Exported for unit tests — follows bundleUsageTestUtils pattern. */
export const builderPayloadTestUtils = { buildBuilderPayload, normalizeIosDependencyManager, parseBuilderRejection, parseMachineVersionUnavailable }

function hasLegacyCredentials(body: RequestBuildBody): boolean {
  const credentials = Reflect.get(body, 'credentials')
  return typeof credentials === 'object' && credentials !== null && Object.keys(credentials).length > 0
}

function validateBuildRequestBody(c: Context, body: RequestBuildBody, userId: string): ValidBuildRequestBody {
  const {
    app_id,
    platform,
    build_mode = 'release',
    build_config = {},
    build_options = {},
    build_credentials = {},
    cache_enabled,
    cache_key,
    ios_dependency_manager,
    use_stored_credentials,
    playstore_upload,
    fallback_credentials,
    trial,
  } = body

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Build request received',
    app_id,
    platform,
    user_id: userId,
  })

  // Reject deprecated `credentials` field — old CLIs must upgrade
  if (hasLegacyCredentials(body)) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Deprecated credentials field received',
      app_id,
      platform,
    })
    throw simpleError(
      'invalid_parameter',
      '`credentials` field is deprecated. Please update your CLI and use `build_credentials` instead.',
    )
  }

  // Validate required fields
  if (!app_id) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Missing app_id' })
    throw simpleError('missing_parameter', 'app_id is required')
  }

  if (!platform) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Missing platform' })
    throw simpleError('missing_parameter', 'platform is required')
  }

  if (!['ios', 'android'].includes(platform)) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid platform', platform })
    throw simpleError('invalid_parameter', 'platform must be ios or android')
  }

  if (build_mode && !['release', 'debug'].includes(build_mode)) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid build_mode', build_mode })
    throw simpleError('invalid_parameter', 'build_mode must be release or debug')
  }

  if (build_config && typeof build_config !== 'object') {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid build_config type' })
    throw simpleError('invalid_parameter', 'build_config must be an object')
  }

  if (cache_enabled !== undefined && typeof cache_enabled !== 'boolean') {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid cache_enabled type' })
    throw simpleError('invalid_parameter', 'cache_enabled must be a boolean')
  }

  if (cache_key !== undefined) {
    if (typeof cache_key !== 'string' || !cache_key.trim()) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid cache_key type' })
      throw simpleError('invalid_parameter', 'cache_key must be a non-empty string')
    }
  }

  if (use_stored_credentials !== undefined && typeof use_stored_credentials !== 'boolean') {
    throw simpleError('invalid_parameter', 'use_stored_credentials must be a boolean')
  }

  if (playstore_upload !== undefined && typeof playstore_upload !== 'boolean') {
    throw simpleError('invalid_parameter', 'playstore_upload must be a boolean')
  }

  if (trial !== undefined && typeof trial !== 'boolean') {
    throw simpleError('invalid_parameter', 'trial must be a boolean')
  }

  if (trial === true) {
    if (!build_options || typeof build_options !== 'object' || Array.isArray(build_options))
      throw simpleError('invalid_parameter', 'build_options must be an object')
    if (use_stored_credentials === true || (build_credentials && Object.keys(build_credentials).length > 0))
      throw simpleError('invalid_parameter', 'A trial build takes no credentials: remove build_credentials and use_stored_credentials.')
  }

  if (use_stored_credentials === true) {
    if (!build_options || typeof build_options !== 'object' || Array.isArray(build_options))
      throw simpleError('invalid_parameter', 'build_options must be an object')
    if (!build_credentials || typeof build_credentials !== 'object' || Array.isArray(build_credentials))
      throw simpleError('invalid_parameter', 'build_credentials must be an object')
    if (fallback_credentials !== undefined && (!fallback_credentials || typeof fallback_credentials !== 'object' || Array.isArray(fallback_credentials)))
      throw simpleError('invalid_parameter', 'fallback_credentials must be an object')
  }

  return {
    app_id,
    platform: platform as 'ios' | 'android',
    build_mode: build_mode as 'release' | 'debug',
    build_config: build_config as Json,
    build_options,
    build_credentials,
    cache_enabled,
    cache_key: cache_key?.trim(),
    ios_dependency_manager: normalizeIosDependencyManager(platform, ios_dependency_manager),
    use_stored_credentials: use_stored_credentials === true,
    playstore_upload,
    fallback_credentials: use_stored_credentials === true ? (fallback_credentials ?? {}) : {},
    trial: trial === true,
  }
}

/**
 * use_stored_credentials: request fallback_credentials (lowest) < stored < request build_credentials
 * < request build_options,
 * validated with the CLI matrix. Only called on the opt-in path so published CLIs are unaffected.
 */
async function resolveStoredBuildCredentials(c: Context, input: {
  appId: string
  platform: BuildPlatform
  buildOptions: Record<string, unknown>
  buildCredentials: Record<string, string>
  fallbackCredentials: Record<string, string>
  playstoreUpload?: boolean
}): Promise<{ buildOptions: Record<string, unknown>, buildCredentials: Record<string, string> }> {
  const stored = await loadStoredBuildCredentials(c, input.appId, input.platform)
  if (!stored) {
    throw quickError(400, 'build_credentials_not_found', `No stored ${input.platform} build credentials for this app. Save them first: npx @capgo/cli@latest build credentials push --platform ${input.platform}. If a build request in the last minute already got this error before you saved them, retry in a minute.`, {
      app_id: input.appId,
      platform: input.platform,
    }, undefined, { alert: false })
  }
  try {
    const result = mergeStoredCredentialsForBuild({
      platform: input.platform,
      stored,
      fallbackCredentials: parseCredentialRecord(input.fallbackCredentials, 'fallback_credentials'),
      requestCredentials: parseCredentialRecord(input.buildCredentials, 'build_credentials'),
      requestBuildOptions: input.buildOptions,
      playstoreUpload: input.playstoreUpload,
    })
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Using stored build credentials',
      app_id: input.appId,
      platform: input.platform,
      stored_key_count: Object.keys(stored).length,
      request_key_count: Object.keys(input.buildCredentials).length,
      fallback_key_count: Object.keys(input.fallbackCredentials).length,
    })
    return result
  }
  catch (error) {
    if (error instanceof BuildCredentialsValidationError) {
      throw quickError(400, 'invalid_build_credentials', error.message, { app_id: input.appId, platform: input.platform }, undefined, { alert: false })
    }
    throw error
  }
}

export async function ensureBuildPermission(c: Context, appId: string, userId: string) {
  // Check if the user has permission to request builds (auth context set by middlewareKey)
  if (!(await checkPermission(c, 'app.build_native', { appId }))) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Unauthorized build request',
      app_id: appId,
      user_id: userId,
    })
    throw simpleError('unauthorized', 'Capgo permission denied: you do not have app.build_native for this app.')
  }
}

export async function getBuildOwnerOrg(c: Context, principal: RlsPrincipal, appId: string): Promise<string> {
  // Get org_id for the app to use as anonymized user ID
  let app: { owner_org: string } | null = null
  let appError: unknown = null
  try {
    app = (await withRlsContext(c, principal, client => appByAppId(appId).run(client)))[0] ?? null
  }
  catch (error) {
    appError = error
  }

  if (appError || !app) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'App not found', app_id: appId, error: appError })
    throw simpleError('not_found', 'App not found')
  }

  return app.owner_org
}

export async function ensureBuildTimePlanAllowed(c: Context, principal: RlsPrincipal, orgId: string, appId: string) {
  // Native builds consume build-time credits; check that metric before creating a builder job.
  let buildTimeAllowed: boolean | null = null
  let buildTimePlanError: unknown = null
  try {
    buildTimeAllowed = await withRlsContext(c, principal, async client => (await checkOrgBuildTimeActionAllowed.run(client, {
      orgId,
      actions: ['build_time'],
      appId,
    })).allowed ?? null)
  }
  catch (error) {
    buildTimePlanError = error
  }
  if (buildTimePlanError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Cannot validate native build plan',
      org_id: orgId,
      app_id: appId,
      error: buildTimePlanError,
    })
    throw quickError(503, 'cannot_validate_build_plan', 'Cannot validate native build plan', { app_id: appId, org_id: orgId })
  }

  if (!buildTimeAllowed) {
    const upgradeUrl = getPlansUpgradeUrl(c)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Native build blocked by build time plan limit',
      org_id: orgId,
      app_id: appId,
    })
    throw quickError(429, 'need_plan_upgrade', `Cannot request native build, upgrade plan to continue to build: ${upgradeUrl}`, {
      app_id: appId,
      org_id: orgId,
      reason: 'build_time',
      upgrade_url: upgradeUrl,
    }, undefined, { alert: false })
  }
}

function getBuilderConfig(c: Context) {
  const builderUrl = getEnv(c, 'BUILDER_URL')
  const builderApiKey = getEnv(c, 'BUILDER_API_KEY')

  if (!builderUrl || !builderApiKey) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder API not configured',
      builder_url_configured: !!builderUrl,
      builder_api_key_configured: !!builderApiKey,
    })
    throwBuilderUnavailable('Build service unavailable (builder not configured)')
  }

  return { builderUrl, builderApiKey }
}

/** Returns the builder's message when it rejected a build pinned to a macOS / Xcode no machine has. */
function parseMachineVersionUnavailable(status: number, body: string): string | null {
  if (status !== 400)
    return null
  try {
    const parsed = JSON.parse(body) as { code?: unknown, error?: unknown }
    return parsed.code === 'runner_version_unavailable' && typeof parsed.error === 'string' && parsed.error.length > 0
      ? parsed.error
      : null
  }
  catch {
    return null
  }
}

const MAX_BUILDER_REJECTION_CHARS = 1_000

/**
 * A builder 4xx means it rejected this request (not that it is down): returns the status and a
 * message to pass to the caller. 401/403/404 stay "unavailable": they mean our builder URL or key
 * is wrong, which the caller cannot fix. The builder's error and zod detail name fields, not values.
 */
function parseBuilderRejection(status: number, body: string): { status: 400 | 409 | 422 | 429, message: string } | null {
  if (status < 400 || status >= 500 || status === 401 || status === 403 || status === 404)
    return null
  let reason = ''
  try {
    const parsed = JSON.parse(body) as { error?: unknown, detail?: unknown }
    reason = [parsed.error, parsed.detail].filter(part => typeof part === 'string' && part.length > 0).join(': ')
  }
  catch {
    reason = ''
  }
  if (reason.length > MAX_BUILDER_REJECTION_CHARS)
    reason = `${reason.slice(0, MAX_BUILDER_REJECTION_CHARS)}…`
  return {
    status: status === 409 || status === 422 || status === 429 ? status : 400,
    message: `Capgo Build rejected this build request${reason ? `: ${reason}` : ` (HTTP ${status})`}`,
  }
}

async function createBuilderJob(c: Context, input: {
  builderUrl: string
  builderApiKey: string
  orgId: string
  actorUserId: string
  appId: string
  platform: 'ios' | 'android'
  uploadPath: string
  buildOptions: Record<string, unknown>
  buildCredentials: Record<string, string>
  cacheEnabled?: boolean
  cacheKey?: string
  priority: number
}): Promise<BuilderJobResponse> {
  const { builderUrl, builderApiKey, orgId, actorUserId, appId, platform, uploadPath, buildOptions, buildCredentials, cacheEnabled, cacheKey, priority } = input
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Calling builder API',
    builder_url: builderUrl,
    org_id: orgId,
    app_id: appId,
    platform,
    artifact_key: uploadPath,
  })

  try {
    const builderResponse = await fetch(`${builderUrl}/jobs`, {
      method: 'POST',
      headers: {
        'x-api-key': builderApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(buildBuilderPayload({
        orgId,
        actorUserId,
        appId,
        uploadPath,
        platform,
        buildOptions,
        buildCredentials,
        cacheEnabled,
        cacheKey,
        priority,
      })),
    })

    if (builderResponse.ok) {
      const builderJob = await builderResponse.json() as BuilderJobResponse
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Builder job created successfully',
        job_id: builderJob.jobId,
        upload_url: builderJob.uploadUrl,
      })
      return builderJob
    }

    const errorText = await builderResponse.text()
    const responseHeaders: Record<string, string> = {}
    builderResponse.headers.forEach((value, key) => {
      responseHeaders[key] = value
    })
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder API returned error',
      builder_url: builderUrl,
      status: builderResponse.status,
      status_text: builderResponse.statusText,
      error_body: errorText,
      response_headers: responseHeaders,
      org_id: orgId,
      app_id: appId,
      platform,
    })
    // The requested macOS / Xcode is not on any build machine: tell the user which versions are.
    const machineUnavailable = parseMachineVersionUnavailable(builderResponse.status, errorText)
    if (machineUnavailable) {
      throw quickError(400, 'build_machine_version_unavailable', machineUnavailable, {
        app_id: appId,
        platform,
      }, undefined, { alert: false })
    }
    // Any other 4xx is a rejection of this request: report it as such, not as an outage.
    const rejection = parseBuilderRejection(builderResponse.status, errorText)
    if (rejection) {
      throw quickError(rejection.status, 'build_request_rejected', rejection.message, {
        app_id: appId,
        platform,
        builder_status: builderResponse.status,
      }, undefined, { alert: false })
    }
    throwBuilderUnavailable('Build service unavailable (builder error)', {
      status: builderResponse.status,
      statusText: builderResponse.statusText,
    })
  }
  catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? (error as { status?: unknown }).status : undefined
    if (status === 503 || status === 400 || status === 409 || status === 422 || status === 429) {
      throw error
    }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder API fetch failed',
      builder_url: builderUrl,
      error: (error as Error)?.message,
      error_stack: (error as Error)?.stack,
      error_name: (error as Error)?.name,
      org_id: orgId,
      app_id: appId,
      platform,
    })
    throwBuilderUnavailable('Build service unavailable (builder call failed)', {}, error)
  }
}

function ensureBuilderUploadUrl(c: Context, builderUrl: string, builderApiKey: string, builderJob: BuilderJobResponse) {
  if (!builderJob.uploadUrl) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder did not return uploadUrl; rejecting request',
      builder_url: builderUrl,
      builder_api_key_present: !!builderApiKey,
    })
    throwBuilderUnavailable('Build service unavailable (upload URL missing)')
  }
}

function getBuildUploadUrl(c: Context, builderJob: BuilderJobResponse) {
  return `${getPublicApiUrl(c)}/build/upload/${builderJob.jobId}`
}

export function buildConfigWithIosDistribution(
  buildConfig: Json,
  platform: 'ios' | 'android',
  buildOptions: Record<string, unknown> | undefined,
): Json {
  if (platform !== 'ios')
    return buildConfig
  const dist = typeof buildOptions?.iosDistribution === 'string' ? buildOptions.iosDistribution.trim() : ''
  if (!dist)
    return buildConfig
  const base = (buildConfig && typeof buildConfig === 'object' && !Array.isArray(buildConfig))
    ? (buildConfig as Record<string, Json>)
    : {}
  return {
    ...base,
    iosDistribution: dist,
  }
}

/** Tells the caller which trial limit refused the build. Counts only: no data of another app or org. */
function throwTrialBuildRefused(appId: string, platform: 'ios' | 'android', row: insertTrialBuildRequest.Row): never {
  const setUp = 'Set up signing credentials to keep building: npx @capgo/cli@latest build init'
  const refusal = row.succeeded || row.attempts >= TRIAL_MAX_ATTEMPTS
    ? { code: 'trial_build_used', message: `This app already used its ${platform} trial build. ${setUp}` }
    : row.other_trial_apps >= TRIAL_MAX_ORG_APPS
      ? { code: 'trial_build_org_limit', message: `This organization already used trial builds on ${TRIAL_MAX_ORG_APPS} apps. ${setUp}` }
      : row.user_other_trial_apps >= TRIAL_MAX_USER_APPS
        ? { code: 'trial_build_user_limit', message: `You already used trial builds on ${TRIAL_MAX_USER_APPS} apps. ${setUp}` }
        : { code: 'trial_build_in_progress', message: `A ${platform} trial build is already in progress for this app. Wait for it to finish, or cancel it.` }
  throw quickError(409, refusal.code, refusal.message, { app_id: appId, platform }, undefined, { alert: false })
}

async function persistBuildRequest(c: Context, input: {
  app_id: string
  org_id: string
  requested_by: string
  platform: 'ios' | 'android'
  build_mode: 'release' | 'debug'
  build_config: Json
  ios_dependency_manager: IosDependencyManager | null
  builder_job_id: string
  upload_session_key: string
  upload_path: string
  upload_url: string
  upload_expires_at: Date
  uses_stored_credentials: boolean
  queue_priority: number
  trial: boolean
}) {
  const {
    app_id,
    org_id,
    requested_by,
    platform,
    build_mode,
    build_config,
    ios_dependency_manager,
    builder_job_id,
    upload_session_key,
    upload_path,
    upload_url,
    upload_expires_at,
    uses_stored_credentials,
    queue_priority,
    trial,
  } = input

  let buildRequestRow: { id: string, status: string } | null = null
  let trialRefusal: insertTrialBuildRequest.Row | null = null
  let insertError: unknown = null
  let pg: PgClient | null = null
  try {
    pg = await getPgClient(c)
    if (trial) {
      // The org and user locks admit one trial of an org, and of a user, at a time, so both limits are exact.
      // One statement then checks the limits and inserts: the check never reads a cached count.
      const row = await withPgTransaction(pg, async (tx) => {
        await lockOrgForUpdate.run(tx, { orgId: org_id })
        await lockUserForUpdate.run(tx, { userId: requested_by })
        return insertTrialBuildRequest.run(tx, {
          appId: app_id,
          ownerOrg: org_id,
          requestedBy: requested_by,
          platform,
          buildMode: build_mode,
          buildConfig: build_config ?? null,
          iosDependencyManager: ios_dependency_manager ?? null,
          builderJobId: builder_job_id,
          uploadSessionKey: upload_session_key,
          uploadPath: upload_path,
          uploadUrl: upload_url,
          uploadExpiresAt: upload_expires_at.toISOString(),
          queuePriority: queue_priority,
          maxAttempts: TRIAL_MAX_ATTEMPTS,
          maxOrgApps: TRIAL_MAX_ORG_APPS,
          maxUserApps: TRIAL_MAX_USER_APPS,
        })
      })
      if (row.id && row.status)
        buildRequestRow = { id: row.id, status: row.status }
      else
        trialRefusal = row
    }
    else buildRequestRow = await insertBuildRequest.run(pg, {
      appId: app_id,
      ownerOrg: org_id,
      requestedBy: requested_by,
      platform,
      buildMode: build_mode,
      buildConfig: build_config ?? null,
      iosDependencyManager: ios_dependency_manager ?? null,
      builderJobId: builder_job_id,
      uploadSessionKey: upload_session_key,
      uploadPath: upload_path,
      uploadUrl: upload_url,
      uploadExpiresAt: upload_expires_at.toISOString(),
      usesStoredCredentials: uses_stored_credentials,
      queuePriority: queue_priority,
    })
  }
  catch (error) {
    insertError = error
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }

  if (trialRefusal)
    throwTrialBuildRefused(app_id, platform, trialRefusal)

  if (insertError || !buildRequestRow) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to persist build request', error: insertError })
    throw simpleError('internal_error', 'Unable to persist build request')
  }

  return buildRequestRow
}

async function recordBuildRequestedTelemetry(c: Context, input: {
  app_id: string
  org_id: string
  platform: 'ios' | 'android'
  build_mode: 'release' | 'debug'
  trial: boolean
  user_id: string
}) {
  // Telemetry MUST NOT break the build request. sendEventToTracking swallows
  // per-provider errors internally, but defend against an unexpected throw at
  // the orchestration layer (e.g. backgroundTask unavailable in tests).
  try {
    await sendEventToTracking(c, {
      event: 'Build Requested',
      channel: 'build-lifecycle',
      user_id: input.user_id,
      groups: { organization: input.org_id },
      tags: {
        app_id: input.app_id,
        org_id: input.org_id,
        platform: input.platform,
        build_mode: input.build_mode,
        trial: String(input.trial),
      },
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Build Requested telemetry failed',
      error: serializeError(error),
    })
  }
}

export async function requestBuild(
  c: Context,
  body: RequestBuildBody,
  apikey: Database['public']['Tables']['apikeys']['Row'],
): Promise<Response> {
  const {
    app_id,
    platform,
    build_mode,
    build_config,
    build_options: requested_build_options,
    build_credentials: requested_build_credentials,
    cache_enabled,
    cache_key,
    ios_dependency_manager,
    use_stored_credentials,
    playstore_upload,
    fallback_credentials,
    trial,
  } = validateBuildRequestBody(c, body, apikey.user_id)

  // An Android trial is a debug build: Gradle signs it with its debug key, no keystore needed.
  const buildMode = trial && platform === 'android' ? 'debug' : build_mode
  await ensureBuildPermission(c, app_id, apikey.user_id)
  if (use_stored_credentials)
    await ensureStoredCredentialsPermission(c, app_id, apikey.user_id)

  // Opt-in only: merge + validate the app's stored credentials before any builder/plan side effect.
  const { buildOptions: build_options, buildCredentials: build_credentials } = use_stored_credentials
    ? await resolveStoredBuildCredentials(c, {
        appId: app_id,
        platform,
        buildOptions: requested_build_options,
        buildCredentials: requested_build_credentials,
        fallbackCredentials: fallback_credentials,
        playstoreUpload: playstore_upload,
      })
    : trial
      ? { buildOptions: trialBuildOptions(platform, requested_build_options, buildMode), buildCredentials: {} }
      : { buildOptions: requested_build_options, buildCredentials: requested_build_credentials }

  // Use authenticated client for data queries - RLS will enforce access
  const principal = apikeyPrincipal(c, apikey.key)
  const org_id = await getBuildOwnerOrg(c, principal, app_id)
  // A trial build is free: it is not held to the plan's build time, and its time is not recorded.
  if (!trial)
    await ensureBuildTimePlanAllowed(c, principal, org_id, app_id)
  // Fail before creating a builder job / upload session when the org is already
  // at its plan concurrency. /build/start still enforces transactionally.
  await assertNativeBuildConcurrencyAvailable(c, {
    orgId: org_id,
    appId: app_id,
    userId: apikey.user_id,
  })

  // The builder cannot serve an empty Android credential set, even for debug builds.
  if (!trial && platform === 'android' && (!build_credentials || Object.keys(build_credentials).length === 0)) {
    throw quickError(400, 'invalid_build_credentials', 'Android builds require signing credentials. Provide build_credentials or set use_stored_credentials to true.', {
      app_id,
      platform,
    }, undefined, { alert: false })
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Creating job in builder',
    org_id,
    app_id,
    platform,
  })

  // Create upload_path BEFORE calling builder so we can pass it
  const upload_session_key = crypto.randomUUID()
  const upload_path = `orgs/${org_id}/apps/${app_id}/native-builds/${upload_session_key}.zip`
  const queuePriority = await resolveOrgNativeBuildQueuePriority(c, org_id)
  const upgradeUrl = getPlansUpgradeUrl(c)
  const { builderUrl, builderApiKey } = getBuilderConfig(c)
  const builderJob = await createBuilderJob(c, {
    builderUrl,
    builderApiKey,
    orgId: org_id,
    actorUserId: apikey.user_id,
    appId: app_id,
    platform,
    uploadPath: upload_path,
    // The builder schedules some builds by dependency manager.
    buildOptions: ios_dependency_manager ? { ...build_options, iosDependencyManager: ios_dependency_manager } : build_options,
    buildCredentials: build_credentials,
    cacheEnabled: cache_enabled,
    cacheKey: cache_key,
    priority: queuePriority.priority,
  })

  ensureBuilderUploadUrl(c, builderUrl, builderApiKey, builderJob)

  const upload_expires_at = new Date(Date.now() + 60 * 60 * 1000)
  const upload_url = getBuildUploadUrl(c, builderJob)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Using Capgo TUS proxy URL for builder',
    proxy_url: upload_url,
    builder_url: builderJob.uploadUrl,
  })

  const buildRequestRow = await persistBuildRequest(c, {
    app_id,
    org_id,
    requested_by: apikey.user_id,
    platform,
    build_mode: buildMode,
    build_config: buildConfigWithIosDistribution(build_config, platform, build_options),
    ios_dependency_manager,
    builder_job_id: builderJob.jobId,
    upload_session_key,
    upload_path,
    upload_url,
    upload_expires_at,
    queue_priority: queuePriority.priority,
    uses_stored_credentials: use_stored_credentials === true,
    trial,
  })

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Build job created',
    job_id: builderJob.jobId,
    org_id,
    app_id,
    platform,
  })

  if (ios_dependency_manager === 'cocoapods')
    await backgroundTask(c, notifyCocoaPodsDeprecation(c, { orgId: org_id, appId: app_id, iosDependencyManager: ios_dependency_manager }))

  await recordBuildRequestedTelemetry(c, {
    app_id,
    org_id,
    platform,
    build_mode: buildMode,
    trial,
    user_id: apikey.user_id,
  })

  return c.json({
    build_request_id: buildRequestRow.id,
    job_id: builderJob.jobId,
    upload_session_key,
    upload_path,
    upload_url, // Capgo proxy URL
    upload_expires_at: upload_expires_at.toISOString(),
    status: buildRequestRow.status,
    queue_priority: queuePriority.priority,
    queue_priority_tier: queuePriority.tier,
    upgrade_url: upgradeUrl,
  } satisfies RequestBuildResponse, 200)
}
