import type { Context } from 'hono'
import type { Database } from '../../utils/supabase.types.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlog } from '../../utils/logging.ts'
import { authorizeBuildUpload } from './upload_url.ts'

type ApikeyRow = Database['public']['Tables']['apikeys']['Row']

/** Never forwards more than the client needs, whatever the builder adds later. */
interface BuilderPartsSession {
  parts_url: string
  part_size: number
  part_count: number
  concurrency: number
  expires_at: string
}

/**
 * Opens an upload of the project archive as parallel parts. The gates run once, here: the
 * session is bound to this job and to its upload deadline, and the parts go straight to the
 * builder. Any refusal tells the client to use the TUS upload, so it is not an incident.
 */
export async function createBuildUploadParts(c: Context, jobId: string, appId: string, size: unknown, apikey: ApikeyRow): Promise<Response> {
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0)
    throw quickError(400, 'invalid_size', 'size must be the archive size in bytes', {}, undefined, { alert: false })
  const { builderUrl, builderApiKey, uploadDeadline } = await authorizeBuildUpload(c, jobId, appId, apikey)
  const response = await fetch(`${builderUrl}/jobs/${encodeURIComponent(jobId)}/input-upload-parts`, {
    method: 'POST',
    headers: { 'x-api-key': builderApiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ size, expires_at: uploadDeadline.toISOString() }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    cloudlog({ requestId: c.get('requestId'), message: 'Parallel build upload not offered', job_id: jobId, status: response.status })
    // 404 from a builder without this route, 501 when it is switched off.
    const unavailable = response.status === 404 || response.status === 501
    throw quickError(unavailable ? 501 : response.status, unavailable ? 'parallel_upload_unavailable' : 'parallel_upload_refused', 'Use the TUS upload for this build', {}, undefined, { alert: false })
  }
  const session = await response.json() as BuilderPartsSession
  return c.json({
    job_id: jobId,
    parts_url: session.parts_url,
    part_size: session.part_size,
    part_count: session.part_count,
    concurrency: session.concurrency,
    expires_at: session.expires_at,
  })
}

/** Gives the archive back, so the client can upload it with TUS. `completed` when the parts already made it. */
export async function abortBuildUploadParts(c: Context, jobId: string, appId: string, apikey: ApikeyRow): Promise<Response> {
  const { builderUrl, builderApiKey } = await authorizeBuildUpload(c, jobId, appId, apikey)
  const response = await fetch(`${builderUrl}/jobs/${encodeURIComponent(jobId)}/input-upload-parts`, {
    method: 'DELETE',
    headers: { 'x-api-key': builderApiKey },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw quickError(502, 'parallel_upload_abort_failed', 'Failed to end the parallel upload', {}, undefined, { alert: false })
  }
  const { completed } = await response.json() as { completed?: boolean }
  return c.json({ job_id: jobId, completed: completed === true })
}
