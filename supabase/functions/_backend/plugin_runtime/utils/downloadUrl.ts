import type { Context } from 'hono'
import { getRuntimeKey } from 'hono/adapter'
import { cloudlog, cloudlogErr } from './logging.ts'
import { normalizeLegacyEncodedManifestFileName } from './manifest_encoding.ts'
import { quickError } from './hono.ts'
import { getEnv } from './utils.ts'
import { servingRegionReaderEpoch } from './servingRegionRollout.js'
import { issueServingGrant, SERVING_GRANT_QUERY_PARAM } from './servingGrant.ts'
import { requestServingAdmission } from './servingPolicyAdmission.ts'
import { s3 } from './s3.ts'
import { usesZoneBandwidth } from './zoneBandwidthConfig.ts'

const EXPIRATION_SECONDS = 604800
const BASE_PATH = 'files/read/attachments'

/** A server-configured file ingress also works for custom API-only hostnames. */
function enforcingDownloadBase(c: Context): URL {
  try {
    const url = new URL(c.env?.PLUGIN_FILE_DOWNLOAD_BASE_URL ?? getEnv(c, 'PLUGIN_FILE_DOWNLOAD_BASE_URL'))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash
      || !url.pathname.endsWith('/files/read/attachments/'))
      throw new Error('Invalid file ingress')
    return url
  }
  catch {
    throw quickError(503, 'file_delivery_unavailable', 'Update file delivery temporarily unavailable')
  }
}

function gatedDownloadUrl(c: Context, key: string, query: Record<string, string>, grant: string | null, base = enforcingDownloadBase(c)) {
  const url = new URL(base.href)
  url.pathname += key.split('/').map(encodeURIComponent).join('/')
  for (const [name, value] of Object.entries(query))
    url.searchParams.set(name, value)
  if (grant)
    url.searchParams.set(SERVING_GRANT_QUERY_PARAM, grant)
  return url.href
}

const grants = new WeakMap<Request, Promise<string | null>>()

/**
 * One grant per request: the policy this request was admitted with, signed
 * for its app, so the files ingress needs no policy read per file. null when
 * the request was not admitted (no policy to sign) or no key is configured;
 * the files ingress then checks its cached policy instead.
 */
export function servingDownloadGrant(c: Context): Promise<string | null> {
  if (!servingRegionReaderEpoch)
    return Promise.resolve(null)
  let grant = grants.get(c.req.raw)
  if (!grant) {
    const admission = requestServingAdmission(c)
    grant = admission
      ? issueServingGrant(c, admission.appId, admission.policy).catch((error: unknown) => {
          cloudlogErr({ requestId: c.get('requestId'), message: 'serving grant unavailable', error })
          return null
        })
      : Promise.resolve(null)
    grants.set(c.req.raw, grant)
  }
  return grant
}

export interface ManifestEntry {
  file_name: string | null
  file_hash: string | null
  download_url: string | null
}

export async function getBundleUrl(
  c: Context,
  r2_path: string | null,
  deviceId: string,
  checksum: string,
) {
  cloudlog({ requestId: c.get('requestId'), message: 'getBundleUrl path', r2_path })
  if (!r2_path)
    return null

  const includeDeviceId = !usesZoneBandwidth(c)

  if (servingRegionReaderEpoch) {
    const base = enforcingDownloadBase(c)
    const query: Record<string, string> = includeDeviceId ? { key: checksum, device_id: deviceId } : { key: checksum }
    return gatedDownloadUrl(c, r2_path, query, await servingDownloadGrant(c), base)
  }

  if (getRuntimeKey() !== 'workerd') {
    try {
      const signedUrl = await s3.getSignedUrl(c, r2_path, EXPIRATION_SECONDS)
      cloudlog({ requestId: c.get('requestId'), message: 'getBundleUrl', signedUrl })
      const url = signedUrl
      // Since it's signed url we cannot add extra query params like checksum and device id
      // TODO: switch to our own file endpoint instead of direct s3 signed url
      return url
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'getBundleUrl', error })
    }
  }
  const url = new URL(c.req.url)
  const finalPath = BASE_PATH
  const downloadUrl = includeDeviceId
    ? `${url.protocol}//${url.host}/${finalPath}/${r2_path}?key=${checksum}&device_id=${deviceId}`
    : `${url.protocol}//${url.host}/${finalPath}/${r2_path}?key=${checksum}`
  return downloadUrl
}

/** `grant`: servingDownloadGrant(c), resolved by the caller (enforcing builds). */
export function getManifestUrl(c: Context, versionId: number, manifest: { file_name?: string | null, file_hash?: string | null, s3_path?: string | null }[] | null, deviceId: string, grant: string | null = null): ManifestEntry[] {
  if (!manifest) {
    return []
  }

  // Outside the catch below: an invalid enforcing download base is a 503,
  // not an empty manifest the plugin would read as a healthy answer.
  const gatedBase = servingRegionReaderEpoch ? enforcingDownloadBase(c) : null
  const includeDeviceId = !usesZoneBandwidth(c)
  try {
    const url = new URL(c.req.url)
    const finalPath = BASE_PATH
    const signKey = versionId
    const gatedQuery: Record<string, string> = includeDeviceId
      ? { key: String(signKey), device_id: deviceId }
      : { key: String(signKey) }
    const querySuffix = includeDeviceId
      ? `?key=${signKey}&device_id=${deviceId}`
      : `?key=${signKey}`

    return manifest.map((entry) => {
      if (!entry.s3_path)
        return null

      return {
        file_name: normalizeLegacyEncodedManifestFileName(entry.file_name, entry.s3_path),
        file_hash: entry.file_hash,
        download_url: gatedBase
          ? gatedDownloadUrl(c, entry.s3_path, gatedQuery, grant, gatedBase)
          : `${url.protocol}//${url.host}/${finalPath}/${entry.s3_path}${querySuffix}`,
      }
    }).filter(entry => entry !== null) as ManifestEntry[]
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getManifestUrl', error, manifest })
    return []
  }
}
