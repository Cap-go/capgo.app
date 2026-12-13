import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { Database } from '../../utils/supabase.types.ts'
import {
  BUILD_TIMEOUT_STATUS,
  calculateBuildRuntimeSeconds,
  calculateRunnerWaitSeconds,
  calculateTimeoutCompletedAt,
  capBuildRuntimeSeconds,
  formatBuildTimeoutError,
  normalizeBuildTimeoutSeconds,
  shouldApplyBuildTimeout,
} from '../../utils/build_timeout.ts'
import { emitBuildTransitionEvent } from '../../utils/build_tracking.ts'
import { isoFromBuilderTimestamp } from '../../utils/builder_capacity.ts'
import { getBuilderXcodeVersion } from '../../utils/builder_machine.ts'
import { persistBuilderBuildOutcome } from '../../utils/builder_onboarding_checklist.ts'
import { explainBuildStatus } from '../../utils/buildDiagnostics.ts'
import { simpleError } from '../../utils/hono.ts'
import type { PgClient } from '../../utils/pg.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, queryJson, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { recordBuildTime } from '../../utils/supabase.ts'
import { getEnv } from '../../utils/utils.ts'
import {
  computeNativeBuildEffectiveQueuePriority,
  nativeBuildQueueTierFromPriority,
} from '../../utils/native_build_queue_priority.ts'
import { pickSavedOutput } from './outputs.ts'

export interface BuildStatusParams {
  job_id: string
  app_id: string
  platform?: 'ios' | 'android'
  /**
   * Ignored on HTTP: external callers always persist. Hosted MCP uses in-process
   * `hostedMcpReadOnly` (see getBuildStatus options), not this query field.
   */
  persist?: boolean | string
}

export interface GetBuildStatusOptions {
  /** Hosted MCP tool only: skip DB sync, billing, webhooks and builder timeout cancel. */
  hostedMcpReadOnly?: boolean
}

interface BuilderStatusResponse {
  job: {
    status: string
    started_at: number | null
    completed_at: number | null
    runner_wait_ms?: number | null
    error: string | null
  }
  machine: Record<string, unknown> | null
  uploadUrl?: string
  outputs?: { kind?: string, downloadUrl?: string, expiresAt?: number }[]
}

/** Ask the builder to cancel a job that exceeded the build timeout window. */
async function cancelTimedOutBuilderJob(c: Context, jobId: string, appId: string): Promise<boolean> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 5000)
  try {
    const builderResponse = await fetch(`${getEnv(c, 'BUILDER_URL')}/jobs/${jobId}/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': getEnv(c, 'BUILDER_API_KEY'),
      },
      // The builder logs why the build stopped instead of "cancelled by user".
      body: JSON.stringify({ app_id: appId, reason: 'timeout' }),
      signal: controller.signal,
    })

    if (!builderResponse.ok) {
      const errorText = await builderResponse.text()
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Builder timeout cancel failed',
        job_id: jobId,
        app_id: appId,
        status: builderResponse.status,
        error: errorText,
      })
      return false
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Timed out build cancelled in builder',
      job_id: jobId,
      app_id: appId,
    })
    return true
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder timeout cancel errored',
      job_id: jobId,
      app_id: appId,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
  finally {
    clearTimeout(timeoutId)
  }
}

/**
 * Poll builder job status for a native build request, optionally syncing DB state, billing, and webhooks.
 * HTTP always persists. Hosted MCP passes `hostedMcpReadOnly: true` in options (in-process).
 */
export async function getBuildStatus(
  c: Context,
  params: BuildStatusParams,
  apikey: Database['public']['Tables']['apikeys']['Row'],
  options?: GetBuildStatusOptions,
): Promise<Response> {
  const { job_id, app_id, platform } = params
  const shouldPersist = !options?.hostedMcpReadOnly

  // Use authenticated client for data queries - RLS will enforce access
  const principal = apikeyPrincipal(c, apikey.key)

  // Bind job_id to app_id under RLS before calling the builder.
  // This prevents cross-app access by mixing an allowed app_id with another app's job_id.
  type StatusBuildRow = Pick<Database['public']['Tables']['build_requests']['Row'],
    'app_id'
    | 'owner_org'
    | 'requested_by'
    | 'platform'
    | 'status'
    | 'build_mode'
    | 'queue_priority'
    | 'created_at'
  >
  let buildRequest: StatusBuildRow | null
  try {
    const rows = await withRlsContext(c, principal, client => queryJson<ReyloRows['json.getBuildStatus']>(
      client,
      `SELECT app_id, owner_org, requested_by, platform, status, build_mode, queue_priority, created_at
      FROM public.build_requests
      WHERE builder_job_id = $1
      LIMIT 2`,
      [job_id],
    ))
    // maybeSingle(): more than one row was an error under PostgREST
    if (rows.length > 1)
      throw new Error('JSON object requested, multiple (or no) rows returned')
    buildRequest = rows[0] ?? null
  }
  catch (buildRequestError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to fetch build_request for status',
      job_id,
      error: buildRequestError instanceof Error ? buildRequestError.message : String(buildRequestError),
    })
    throw simpleError('internal_error', 'Failed to fetch build request')
  }

  if (!buildRequest || buildRequest.app_id !== app_id) {
    // Treat missing row and mismatched app_id as unauthorized to avoid leaking job existence.
    throw simpleError('unauthorized', 'You do not have permission to view builds for this app')
  }

  // Security: Check if user has read access to the job's app (auth context set by middlewareKey)
  if (!(await checkPermission(c, 'app.read', { appId: buildRequest.app_id }))) {
    throw simpleError('unauthorized', 'You do not have permission to view builds for this app')
  }

  type AppTimeoutRow = Pick<Database['public']['Tables']['apps']['Row'], 'build_timeout_seconds' | 'build_timeout_updated_at'>
  let appSettings: AppTimeoutRow | null = null
  let appSettingsError: string | undefined
  try {
    const rows = await withRlsContext(c, principal, client => queryJson<ReyloRows['json.getBuildStatus.2']>(
      client,
      'SELECT build_timeout_seconds, build_timeout_updated_at FROM public.apps WHERE app_id = $1 LIMIT 2',
      [buildRequest.app_id],
    ))
    // single(): zero or several rows was an error under PostgREST
    if (rows.length === 1)
      appSettings = rows[0]
    else
      appSettingsError = 'JSON object requested, multiple (or no) rows returned'
  }
  catch (error) {
    appSettingsError = error instanceof Error ? error.message : String(error)
  }

  if (appSettingsError || !appSettings) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to fetch app build timeout for status',
      app_id: buildRequest.app_id,
      error: appSettingsError,
    })
    throw simpleError('internal_error', 'Failed to fetch app build timeout')
  }

  const org_id = buildRequest.owner_org
  const timeoutSeconds = normalizeBuildTimeoutSeconds(appSettings.build_timeout_seconds)
  const resolvedPlatform = (buildRequest.platform === 'ios' || buildRequest.platform === 'android')
    ? buildRequest.platform
    : (platform === 'ios' || platform === 'android' ? platform : 'android')

  // Fetch status from builder
  const builderResponse = await fetch(`${getEnv(c, 'BUILDER_URL')}/jobs/${job_id}`, {
    method: 'GET',
    headers: {
      'x-api-key': getEnv(c, 'BUILDER_API_KEY'),
    },
  })

  if (!builderResponse.ok) {
    const errorText = await builderResponse.text()
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder status fetch failed',
      job_id,
      status: builderResponse.status,
      error: errorText,
    })
    throw simpleError('builder_error', `Failed to get build status: ${errorText}`)
  }

  const builderJob = await builderResponse.json() as BuilderStatusResponse
  const runtimeSeconds = calculateBuildRuntimeSeconds(builderJob.job.started_at, builderJob.job.completed_at)
  const runnerWaitSeconds = calculateRunnerWaitSeconds(builderJob.job.runner_wait_ms)
  const timedOut = shouldApplyBuildTimeout(
    builderJob.job.started_at,
    builderJob.job.completed_at,
    builderJob.job.status,
    timeoutSeconds,
    appSettings.build_timeout_updated_at,
  )
  const timeoutCompletedAt = timedOut && typeof builderJob.job.started_at === 'number'
    ? calculateTimeoutCompletedAt(builderJob.job.started_at, timeoutSeconds)
    : null
  let timeoutApplied = false

  if (timedOut && builderJob.job.completed_at)
    timeoutApplied = shouldPersist
  else if (timedOut && shouldPersist)
    timeoutApplied = await cancelTimedOutBuilderJob(c, job_id, buildRequest.app_id)

  const effectiveStatus = timeoutApplied ? BUILD_TIMEOUT_STATUS : builderJob.job.status
  const effectiveError = timeoutApplied ? formatBuildTimeoutError(timeoutSeconds) : builderJob.job.error || null
  const effectiveCompletedAt = timeoutApplied ? timeoutCompletedAt : builderJob.job.completed_at
  const effectiveBuildTimeSeconds = runtimeSeconds === null
    ? null
    : timeoutApplied
      ? capBuildRuntimeSeconds(runtimeSeconds, timeoutSeconds)
      : runtimeSeconds

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Build status fetched',
    job_id,
    status: effectiveStatus,
    builder_status: builderJob.job.status,
    started_at: builderJob.job.started_at,
    completed_at: effectiveCompletedAt,
    runner_wait_seconds: runnerWaitSeconds,
    timeout_seconds: timeoutSeconds,
    timed_out: timedOut,
  })

  // Update build_requests table with current status
  // Use admin client: access was already verified above (RLS SELECT + checkPermission).
  // The data written comes from the trusted builder API, not from user input.
  // An RLS UPDATE policy would let API-key holders forge status/build-time, so we bypass RLS here.
  //
  // Optimistic concurrency-control (CAS) guard: `.eq('status', previousStatus)` ensures
  // only one writer wins when two concurrent pollers race on the same job. The
  // `.select('id')` lets us detect whether this writer actually advanced the row;
  // if `updatedRows` is empty, another writer already moved the status and has
  // (or will) emit the lifecycle event — skip emission here to avoid double-firing.
  const previousStatus = buildRequest.status
  const baseQueuePriority = typeof buildRequest.queue_priority === 'number'
    ? buildRequest.queue_priority
    : null
  const enqueuedAtMs = buildRequest.created_at
    ? Date.parse(buildRequest.created_at)
    : Date.now()
  const effectiveQueuePriority = baseQueuePriority !== null
    ? computeNativeBuildEffectiveQueuePriority(baseQueuePriority, enqueuedAtMs)
    : null

  const statusPayload: Record<string, unknown> = {
    job_id,
    status: effectiveStatus,
    diagnostic: explainBuildStatus(effectiveStatus),
    poll_after_seconds: 15,
    machine: builderJob.machine || null,
    started_at: builderJob.job.started_at,
    completed_at: effectiveCompletedAt,
    runner_wait_seconds: runnerWaitSeconds,
    build_time_seconds: timeoutApplied
      ? effectiveBuildTimeSeconds
      : builderJob.job.started_at && builderJob.job.completed_at
        ? runtimeSeconds
        : null,
    error: effectiveError,
    upload_url: builderJob.uploadUrl || null,
    saved_output: pickSavedOutput(builderJob.outputs, resolvedPlatform) ?? null,
    queue_priority: baseQueuePriority,
    effective_queue_priority: effectiveQueuePriority,
    queue_priority_tier: baseQueuePriority !== null
      ? nativeBuildQueueTierFromPriority(baseQueuePriority)
      : null,
  }

  if (!shouldPersist && timedOut && !timeoutApplied) {
    statusPayload.timeout_exceeded = true
    statusPayload.timeout_warning = `${formatBuildTimeoutError(timeoutSeconds)}. This hosted MCP poll is read-only: it does not cancel the builder job or update billing. Cancel with capgo_cancel_build if you need to stop the job, or wait for Capgo reconciliation to finish the job and record build time.`
  }

  let updatedCount = 0
  let updateFailed = false
  let pg: PgClient | null = null
  if (!shouldPersist)
    return c.json({ ...statusPayload, persisted: false }, 200)

  try {
    pg = await getPgClient(c)
    // Null builder timestamps/xcode leave the stored value untouched, as the omitted
    // supabase-js update fields did.
    const result = await pg.query<ReyloRows['getBuildStatus']>(
      `UPDATE public.build_requests
      SET status = $4,
        last_error = $5,
        runner_wait_seconds = $6,
        started_at = COALESCE($7::timestamptz, started_at),
        completed_at = COALESCE($8::timestamptz, completed_at),
        xcode_version = COALESCE($9::text, xcode_version),
        updated_at = $10
      WHERE builder_job_id = $1 AND app_id = $2 AND status = $3
      RETURNING id`,
      [
        job_id,
        buildRequest.app_id,
        previousStatus,
        effectiveStatus,
        effectiveError,
        runnerWaitSeconds,
        isoFromBuilderTimestamp(builderJob.job.started_at) ?? null,
        isoFromBuilderTimestamp(effectiveCompletedAt) ?? null,
        getBuilderXcodeVersion(builderJob.machine) ?? null,
        new Date().toISOString(),
      ],
    )
    updatedCount = result.rowCount ?? 0
  }
  catch (updateError) {
    updateFailed = true
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to update build_requests status',
      job_id,
      error: updateError instanceof Error ? updateError.message : String(updateError),
    })
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }

  if (!updateFailed && updatedCount > 0) {
    await persistBuilderBuildOutcome(c, { appId: buildRequest.app_id, platform: resolvedPlatform, status: effectiveStatus })
    await emitBuildTransitionEvent(c, {
      jobId: job_id,
      previousStatus,
      effectiveStatus,
      timeoutApplied,
      effectiveError,
      effectiveBuildTimeSeconds,
      build: {
        app_id: buildRequest.app_id,
        platform: buildRequest.platform,
        build_mode: buildRequest.build_mode,
        owner_org: buildRequest.owner_org,
        requested_by: buildRequest.requested_by,
      },
    })
  }
  // else: another writer already advanced the status (or it never matched
  // previousStatus) — skip emission to avoid double-firing. recordBuildTime
  // below stays unconditional: it's idempotent at the DB layer, and skipping
  // it would let billing miss a build.

  const shouldRecordBuildTime = !!builderJob.job.started_at
    && (timeoutApplied || ((effectiveStatus === 'succeeded' || effectiveStatus === 'failed') && !!builderJob.job.completed_at))

  if (shouldRecordBuildTime && effectiveBuildTimeSeconds !== null && effectiveCompletedAt) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Recording build time',
      job_id,
      org_id,
      build_time_seconds: effectiveBuildTimeSeconds,
      raw_build_time_seconds: runtimeSeconds,
      timeout_seconds: timeoutSeconds,
      platform: resolvedPlatform,
    })

    await recordBuildTime(
      c,
      org_id,
      apikey.user_id,
      job_id,
      resolvedPlatform,
      effectiveBuildTimeSeconds,
      effectiveCompletedAt,
      buildRequest.app_id,
    )
  }

  return c.json({ ...statusPayload, persisted: !updateFailed && updatedCount > 0 }, 200)
}
