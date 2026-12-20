import type { Context } from 'hono'
import { parsePreviewHostname } from '../../shared/preview-subdomain.ts'
import { quickError } from '../plugin_runtime/utils/hono.ts'
import { SERVING_GRANT_QUERY_PARAM, verifyServingGrant } from '../plugin_runtime/utils/servingGrant.ts'
import { assertServingIngress, enforceServingPolicy, requestServingPolicy } from '../plugin_runtime/utils/servingPolicy.ts'
import { admitServingRequest, requestServingAdmission } from '../plugin_runtime/utils/servingPolicyAdmission.ts'
import { hasServingRegionExclusions } from '../plugin_runtime/utils/servingRegions.ts'
import { servingRegionReaderEpoch } from '../plugin_runtime/utils/servingRegionRollout.js'
import { decodeTusUploadStorageKey, parseAppScopedAttachmentPath } from './util.ts'

/**
 * Use the actual storage key, never a caller's app_id or hostname.
 *
 * Bundle URLs issued by /updates carry a grant signed with the policy
 * /updates already checked: verifying it is local crypto, so a 5k-file delta
 * adds no policy read at all. Requests without a valid grant (CLI checks,
 * expired or older URLs) use the same purge-invalidated cached policy as the
 * plugin endpoints.
 */
export async function enforceFileServingPolicy(c: Context, fileId: string) {
  if (!servingRegionReaderEpoch)
    return
  // Same storage key as setKeyFromIdParam: a supported TUS upload ID decodes to it.
  const scope = parseAppScopedAttachmentPath(decodeTusUploadStorageKey(fileId) ?? fileId)
  if (scope?.kind !== 'scoped')
    throw quickError(503, 'serving_policy_unavailable', 'File delivery policy unavailable')
  const admitted = requestServingAdmission(c)
  if (admitted) {
    if (admitted.appId !== scope.app_id)
      throw quickError(503, 'serving_policy_unavailable', 'Serving policy app identity mismatch')
    return
  }
  const grant = new URL(c.req.url).searchParams.get(SERVING_GRANT_QUERY_PARAM)
  const granted = await verifyServingGrant(c, scope.app_id, grant)
  if (!granted) {
    await enforceServingPolicy(c, scope.app_id)
    return
  }
  assertServingIngress(c, granted)
  admitServingRequest(c, { appId: scope.app_id, policy: granted })
}

/** Public previews must not become another bundle download ingress. */
export async function enforcePreviewServingPolicy(c: Context) {
  if (!servingRegionReaderEpoch)
    return
  const preview = parsePreviewHostname(c.req.header('host') || new URL(c.req.url).hostname)
  if (!preview)
    throw quickError(503, 'serving_policy_unavailable', 'Preview delivery policy unavailable')
  await enforceServingPolicy(c, preview.appId)
  const policy = requestServingPolicy(c)
  // Preview metadata currently uses the console database lane. Restricted
  // apps cannot enter that lane or emit an uncontrolled external download URL.
  if (policy && hasServingRegionExclusions(policy))
    throw quickError(503, 'preview_unavailable', 'Preview unavailable with these update regions')
}

/** Clients must return to ingress after a preference change. Inner caches stay reusable. */
export function withFileServingHeaders(response: Response) {
  if (!servingRegionReaderEpoch)
    return response
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'private, no-store, no-transform')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
