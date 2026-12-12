import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { Database } from '../../utils/supabase.types.ts'
import { TERMINAL_BUILD_STATUSES } from '../../utils/build_timeout.ts'
import { simpleError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import type { PgClient } from '../../utils/pg.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { apikeyPrincipal, queryJson, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { getEnv } from '../../utils/utils.ts'

const BUILDER_CANCEL_TIMEOUT_MS = 30_000

function normalizeRequiredParam(value: string, field: string): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized)
    throw simpleError('invalid_request', `Missing ${field}`)
  return normalized
}

async function requestBuilderCancel(
  c: Context,
  jobId: string,
): Promise<{ status: string, message: string }> {
  let builderResponse: Response
  try {
    builderResponse = await fetch(`${getEnv(c, 'BUILDER_URL')}/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST',
      headers: {
        'x-api-key': getEnv(c, 'BUILDER_API_KEY'),
      },
      signal: AbortSignal.timeout(BUILDER_CANCEL_TIMEOUT_MS),
    })
  }
  catch (fetchError) {
    const reason = fetchError instanceof Error ? fetchError.message : String(fetchError)
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder cancel request failed',
      job_id: jobId,
      error: reason,
    })
    throw simpleError('builder_error', `Failed to reach builder to cancel build: ${reason}`)
  }

  if (!builderResponse.ok) {
    const errorText = await builderResponse.text().catch(() => '')
    const detail = errorText || `HTTP ${builderResponse.status}`
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder cancel failed',
      job_id: jobId,
      status: builderResponse.status,
      error: errorText,
    })
    throw simpleError('builder_error', `Failed to cancel build: ${detail}`)
  }

  const parsedResult = await builderResponse.json().catch(() => null) as { jobId?: string, status?: string, message?: string } | null
  const status = typeof parsedResult?.status === 'string' && parsedResult.status.trim()
    ? parsedResult.status
    : 'cancelled'
  const message = typeof parsedResult?.message === 'string' && parsedResult.message.trim()
    ? parsedResult.message
    : 'Build cancelled'
  return { status, message }
}

async function markBuildRequestCancelled(c: Context, jobId: string, appId: string): Promise<void> {
  // Update build_requests status to cancelled so the concurrency slot is freed immediately.
  // Use admin client: access was already verified above (RLS SELECT + checkPermission).
  // build_requests has no UPDATE policy for anon/authenticated, so the API-key client
  // would silently update 0 rows. Only non-terminal rows are moved to cancelled.
  let pg: PgClient | null = null
  try {
    pg = await getPgClient(c)
    await pg.query(
      `UPDATE public.build_requests
      SET status = 'cancelled', updated_at = $3
      WHERE builder_job_id = $1 AND app_id = $2 AND NOT (status = ANY($4::text[]))`,
      [jobId, appId, new Date().toISOString(), [...TERMINAL_BUILD_STATUSES]],
    )
  }
  catch (updateError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to update build_requests status to cancelled',
      job_id: jobId,
      error: updateError instanceof Error ? updateError.message : String(updateError),
    })
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
}

export async function cancelBuild(
  c: Context,
  jobId: string,
  appId: string,
  apikey: Database['public']['Tables']['apikeys']['Row'],
): Promise<Response> {
  const normalizedJobId = normalizeRequiredParam(jobId, 'job_id')
  const normalizedAppId = normalizeRequiredParam(appId, 'app_id')

  if (!(await checkPermission(c, 'app.build_native', { appId: normalizedAppId }))) {
    const errorMsg = 'You do not have permission to cancel builds for this app'
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Unauthorized cancel build',
      job_id: normalizedJobId,
      app_id: normalizedAppId,
      user_id: apikey.user_id,
    })
    throw simpleError('unauthorized', errorMsg)
  }

  // Bind jobId to its request owner before calling the builder.
  const principal = apikeyPrincipal(c, apikey.key)
  let buildRequest: { app_id: string } | null
  try {
    const rows = await withRlsContext(c, principal, client => queryJson<ReyloRows['json.cancelBuild']>(
      client,
      'SELECT app_id FROM public.build_requests WHERE builder_job_id = $1 AND app_id = $2 LIMIT 2',
      [normalizedJobId, normalizedAppId],
    ))
    // maybeSingle(): more than one row was an error under PostgREST
    if (rows.length > 1)
      throw new Error('JSON object requested, multiple (or no) rows returned')
    buildRequest = rows[0] ?? null
  }
  catch (buildRequestError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to fetch build_request for cancel build',
      job_id: normalizedJobId,
      error: buildRequestError instanceof Error ? buildRequestError.message : String(buildRequestError),
    })
    throw simpleError('internal_error', 'Failed to fetch build request')
  }

  if (!buildRequest) {
    const errorMsg = 'You do not have permission to cancel builds for this app'
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Unauthorized cancel build (job/app mismatch or missing)',
      job_id: normalizedJobId,
      app_id: normalizedAppId,
      user_id: apikey.user_id,
    })
    throw simpleError('unauthorized', errorMsg)
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Cancel build request',
    job_id: normalizedJobId,
    app_id: normalizedAppId,
    user_id: apikey.user_id,
  })

  const builderResult = await requestBuilderCancel(c, normalizedJobId)

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Build cancelled',
    job_id: normalizedJobId,
    status: builderResult.status,
  })

  await markBuildRequestCancelled(c, normalizedJobId, normalizedAppId)

  return c.json({
    job_id: normalizedJobId,
    status: builderResult.status,
    message: builderResult.message,
  }, 200)
}
