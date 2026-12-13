import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { BuildPlatform } from '../../utils/build_credentials_validation.ts'
import type { Database, Json } from '../../utils/supabase.types.ts'
import { BuildCredentialsValidationError, mergeStoredCredentialsForBuild, parseCredentialRecord } from '../../utils/build_credentials_validation.ts'
import { notifyCocoaPodsDeprecation } from '../../utils/cocoapods_deprecation.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import { cloudlog, cloudlogErr, serializeError } from '../../utils/logging.ts'
import type { PgClient } from '../../utils/pg.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, queryJson, withRlsContext } from '../../utils/pg_rls.ts'
import { getPublicApiUrl } from '../../utils/publicApiUrl.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { sendEventToTracking } from '../../utils/tracking.ts'
import { backgroundTask, getEnv } from '../../utils/utils.ts'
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
    const rows = await withRlsContext(c, principal, async client => (await client.query<ReyloRows['getBuildOwnerOrg']>(
      'SELECT owner_org FROM public.apps WHERE app_id = $1',
      [appId],
    )).rows)
    app = rows[0] ?? null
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
    buildTimeAllowed = await withRlsContext(c, principal, async client => (await client.query<ReyloRows['ensureBuildTimePlanAllowed']>(
      `SELECT public.is_allowed_action_org_action(orgid => $1, actions => $2::public.action_type[], appid => $3) AS allowed`,
      [orgId, ['build_time'], appId],
    )).rows[0]?.allowed ?? null)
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
  } = input

  let buildRequestRow: Database['public']['Tables']['build_requests']['Row'] | null = null
  let insertError: unknown = null
  let pg: PgClient | null = null
  try {
    pg = await getPgClient(c)
    const rows = await queryJson<Database['public']['Tables']['build_requests']['Row']>(
      pg,
      `INSERT INTO public.build_requests (
        app_id, owner_org, requested_by, platform, build_mode, build_config, ios_dependency_manager,
        status, builder_job_id, upload_session_key, upload_path, upload_url, upload_expires_at, uses_stored_credentials, queue_priority
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 'pending', $8, $9, $10, $11, $12, $13, $14)
      RETURNING *`,
      [
        app_id,
        org_id,
        requested_by,
        platform,
        build_mode,
        build_config === null ? null : JSON.stringify(build_config),
        ios_dependency_manager,
        builder_job_id,
        upload_session_key,
        upload_path,
        upload_url,
        upload_expires_at.toISOString(),
        uses_stored_credentials,
        queue_priority,
      ],
    )
    buildRequestRow = rows[0] ?? null
  }
  catch (error) {
    insertError = error
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }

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
  } = validateBuildRequestBody(c, body, apikey.user_id)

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
    : { buildOptions: requested_build_options, buildCredentials: requested_build_credentials }

  // Use authenticated client for data queries - RLS will enforce access
  const principal = apikeyPrincipal(c, apikey.key)
  const org_id = await getBuildOwnerOrg(c, principal, app_id)
  await ensureBuildTimePlanAllowed(c, principal, org_id, app_id)
  // Fail before creating a builder job / upload session when the org is already
  // at its plan concurrency. /build/start still enforces transactionally.
  await assertNativeBuildConcurrencyAvailable(c, {
    orgId: org_id,
    appId: app_id,
    userId: apikey.user_id,
  })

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
    build_mode,
    build_config: buildConfigWithIosDistribution(build_config, platform, build_options),
    ios_dependency_manager,
    builder_job_id: builderJob.jobId,
    upload_session_key,
    upload_path,
    upload_url,
    upload_expires_at,
    queue_priority: queuePriority.priority,
    uses_stored_credentials: use_stored_credentials === true,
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
    build_mode,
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
