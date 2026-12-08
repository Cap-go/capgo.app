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

export async function cancelBuild(
  c: Context,
  jobId: string,
  appId: string,
  apikey: Database['public']['Tables']['apikeys']['Row'],
): Promise<Response> {
  const normalizedJobId = typeof jobId === 'string' ? jobId.trim() : ''
  const normalizedAppId = typeof appId === 'string' ? appId.trim() : ''
  if (!normalizedJobId)
    throw simpleError('invalid_request', 'Missing job_id')
  if (!normalizedAppId)
    throw simpleError('invalid_request', 'Missing app_id')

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
    const rows = await withRlsContext(c, principal, client => queryJson<{ app_id: string }>(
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

  // Call builder to cancel the job with a bounded timeout.
  let builderResponse: Response
  try {
    builderResponse = await fetch(`${getEnv(c, 'BUILDER_URL')}/jobs/${encodeURIComponent(normalizedJobId)}/cancel`, {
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
      job_id: normalizedJobId,
      error: reason,
    })
    throw simpleError('builder_error', `Failed to reach builder to cancel build: ${reason}`)
  }

  if (!builderResponse.ok) {
    const errorText = await builderResponse.text().catch(() => '')
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Builder cancel failed',
      job_id: normalizedJobId,
      status: builderResponse.status,
      error: errorText,
    })
    throw simpleError('builder_error', `Failed to cancel build: ${errorText || `HTTP ${builderResponse.status}`}`)
  }

  const parsedResult = await builderResponse.json().catch(() => null) as { jobId?: string, status?: string, message?: string } | null
  const builderStatus = typeof parsedResult?.status === 'string' && parsedResult.status.trim()
    ? parsedResult.status
    : 'cancelled'
  const builderMessage = typeof parsedResult?.message === 'string' && parsedResult.message.trim()
    ? parsedResult.message
    : 'Build cancelled'

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Build cancelled',
    job_id: normalizedJobId,
    status: builderStatus,
  })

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
      [normalizedJobId, normalizedAppId, new Date().toISOString(), [...TERMINAL_BUILD_STATUSES]],
    )
  }
  catch (updateError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to update build_requests status to cancelled',
      job_id: normalizedJobId,
      error: updateError instanceof Error ? updateError.message : String(updateError),
    })
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }

  return c.json({
    job_id: normalizedJobId,
    status: builderStatus,
    message: builderMessage,
  }, 200)
}
