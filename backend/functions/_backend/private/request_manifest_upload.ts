import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { ManifestUploadRequest, ManifestUploadResponse } from '../utils/manifest_upload.ts'
import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { quickError } from '../utils/hono.ts'
import { middlewareKey } from '../utils/hono_middleware.ts'
import { cloudlog } from '../utils/logging.ts'
import { manifestReuseResolver } from '../utils/manifest_upload_reuse.ts'
import { createManifestUploadResponse, ManifestUploadRequestError, parseManifestUploadRequestBody, resolveManifestUploadPublicBaseUrl, validateManifestUploadRequest } from '../utils/manifest_upload.ts'
import { closeClient, getPgExecutor, getPgClient, logPgError } from '../utils/pg.ts'
import { throwDatabaseLookupError, throwDatabaseUnavailable } from '../utils/pg_auth_lookup.ts'
import { isTransientPgError } from '../utils/pg_errors.ts'
import { getAppPlanStatePg } from '../utils/pg_files.ts'
import { chinaApiOriginForRequest } from '../utils/publicApiUrl.ts'
import { onPremiseAppResponse } from '../utils/rateLimitInfo.ts'
import { checkPermissionPg } from '../utils/rbac.ts'
import { requirePreviewVersionOwnership } from '../utils/preview_version_ownership.ts'
import { getEnv } from '../utils/utils.ts'
import { getManifestUploadVersion } from './queries.generated.ts'
import { requireOrgBillingActive } from '../utils/org_billing_gate.ts'

export const app = new Hono<MiddlewareKeyVariables>()
// Bandwidth is unlimited on every plan, so it never blocks an upload.
const ATTACHMENT_PLAN_LIMIT: Array<'mau' | 'storage'> = ['mau', 'storage']

function manifestUploadError(error: ManifestUploadRequestError): never {
  return quickError(error.status, error.code, error.message, error.moreInfo)
}

export function manifestUploadPublicUrl(c: Parameters<typeof getEnv>[0]): string {
  const chinaApiOrigin = chinaApiOriginForRequest(c.req.url)
  if (chinaApiOrigin)
    return chinaApiOrigin
  return getEnv(c, 'FILES_PUBLIC_URL') || getEnv(c, 'PUBLIC_URL')
}

app.post('/', middlewareKey({ usePostgres: true, readOnly: false, rateLimitScope: 'upload' }), async (c) => {
  const startedAt = Date.now()
  let request: ManifestUploadRequest
  let requestBytes = 0
  try {
    const parsed = await parseManifestUploadRequestBody(c.req.raw)
    requestBytes = parsed.byteLength
    request = validateManifestUploadRequest(parsed.body)
  }
  catch (error) {
    if (error instanceof ManifestUploadRequestError)
      return manifestUploadError(error)
    throw error
  }

  const auth = c.get('auth')
  if (!auth?.userId)
    return quickError(401, 'not_authorized', 'Not authorized')

  const pgClient = await getPgClient(c, false)
  try {
    const pgDb = getPgExecutor(pgClient)
    const version = await getManifestUploadVersion.run(pgDb, { versionId: request.version_id })

    const apikey = c.get('capgkey') ?? null
    if (!version || !(await checkPermissionPg(c, 'app.upload_bundle', { appId: version.appId }, pgDb, auth.userId, apikey)))
      return quickError(404, 'error_version_not_found', 'Version not found')
    await requirePreviewVersionOwnership(c, request.version_id, pgClient)
    // Paywall (no-op without Stripe), after app.upload_bundle: new storage needs a fitting plan.
    await requireOrgBillingActive(c, { appId: version.appId }, { mode: 'good_plan', callerAuthorized: true })

    const appPlanLookup = await getAppPlanStatePg(c, version.appId, pgClient, ATTACHMENT_PLAN_LIMIT)
    if (appPlanLookup.kind === 'db_error')
      throwDatabaseLookupError(c, 'request_manifest_upload.getAppPlanStatePg', appPlanLookup.error)
    if (appPlanLookup.kind === 'not_found')
      return quickError(404, 'error_version_not_found', 'Version not found')
    const appPlan = appPlanLookup.value
    if (!appPlan.plan_valid)
      return onPremiseAppResponse(c)

    if (version.deleted || version.deletedAt || version.storageProvider !== 'r2-direct') {
      return quickError(409, 'error_version_not_uploadable', 'Version is not uploadable', {
        storage_provider: version.storageProvider,
      })
    }
    if (request.delta_encryption.enabled && !version.sessionKey) {
      return quickError(409, 'error_delta_encryption_invalid', 'Delta encryption configuration is invalid', {
        field: 'delta_encryption.enabled',
      })
    }

    const publicBaseUrl = resolveManifestUploadPublicBaseUrl(c.req.url, manifestUploadPublicUrl(c))
    const capabilitySecret = getEnv(c, 'MANIFEST_UPLOAD_CAPABILITY_SECRET')
    if (capabilitySecret && capabilitySecret === getEnv(c, 'MANIFEST_SIZE_RECEIPT_SECRET'))
      return quickError(503, 'upload_authorization_unavailable', 'Upload authorization is unavailable')
    let response: ManifestUploadResponse
    try {
      response = await createManifestUploadResponse(request, {
        ownerOrg: appPlan.owner_org,
        appId: version.appId,
        sessionKey: version.sessionKey,
        secret: capabilitySecret,
        keyId: getEnv(c, 'MANIFEST_UPLOAD_CAPABILITY_KEY_ID'),
        publicBaseUrl,
        resolveReuseReceipts: manifestReuseResolver(c),
      })
    }
    catch (error) {
      if (error instanceof ManifestUploadRequestError)
        return manifestUploadError(error)
      throw error
    }

    const jsonResponse = c.json(response)
    const responseBytes = (await jsonResponse.clone().arrayBuffer()).byteLength
    let reuseCount = 0
    for (const entry of response.entries) {
      if (entry.action === 'reuse')
        reuseCount++
    }
    cloudlog({
      requestId: c.get('requestId'),
      message: 'request_manifest_upload done',
      version_id: request.version_id,
      entry_count: request.entries.length,
      reuse_count: reuseCount,
      request_bytes: requestBytes,
      response_bytes: responseBytes,
      elapsed_ms: Date.now() - startedAt,
    })
    return jsonResponse
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    logPgError(c, 'request_manifest_upload', error)
    if (isTransientPgError(error))
      throwDatabaseUnavailable(c, 'request_manifest_upload', error)
    return quickError(503, 'upstream_unavailable', 'Upload authorization state temporarily unavailable')
  }
  finally {
    await closeClient(c, pgClient)
  }
})
