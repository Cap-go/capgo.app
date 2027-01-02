import type { Context } from 'hono'
import { servingRegionReaderEpoch } from './servingRegionRollout.js'
import { cloudlogErr } from './logging.ts'
import { normalizeLegacyEncodedManifestFileName } from './manifest_encoding.ts'
import { quickError } from './hono.ts'
import { getEnv } from './utils.ts'
import { issueServingGrant, SERVING_GRANT_QUERY_PARAM } from './servingGrant.ts'
import { requestServingAdmission } from './servingPolicyAdmission.ts'
import { usesZoneBandwidth } from './zoneBandwidthConfig.ts'

const BASE_PATH = 'files/read/attachments'
// Characters left untouched by both encodeURIComponent and WHATWG URL.pathname.
const UNSAFE_GATED_PATH_RE = /[^A-Za-z0-9\-_./]/
// Standalone `.` or `..` segments trigger WHATWG URL path normalization.
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/

function isFastGatedPath(key: string): boolean {
  if (!key || UNSAFE_GATED_PATH_RE.test(key))
    return false
  if (key.charCodeAt(0) === 46 || key.includes('/.'))
    return !DOT_SEGMENT_RE.test(key)
  return true
}

function buildGatedQuerySuffix(query: Record<string, string>, grant: string | null): string {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query))
    params.set(name, value)
  if (grant)
    params.set(SERVING_GRANT_QUERY_PARAM, grant)
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}

/** A server-configured file ingress also works for custom API-only hostnames. */
function enforcingDownloadBase(c: Context): URL {
  try {
    const url = new URL(c.env?.PLUGIN_FILE_DOWNLOAD_BASE_URL ?? getEnv(c, 'PLUGIN_FILE_DOWNLOAD_BASE_URL'))
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
      || url.search || url.hash || url.href.includes('?') || url.href.includes('#')
      || !url.pathname.endsWith('/files/read/attachments/'))
      throw new Error('Invalid file ingress')
    return url
  }
  catch {
    throw quickError(503, 'file_delivery_unavailable', 'Update file delivery temporarily unavailable')
  }
}

function gatedDownloadUrlSlow(
  base: URL,
  key: string,
  query: Record<string, string>,
  grant: string | null,
) {
  const url = new URL(`${base.origin}${base.pathname}`)
  url.pathname += key.split('/').map(encodeURIComponent).join('/')
  for (const [name, value] of Object.entries(query))
    url.searchParams.set(name, value)
  if (grant)
    url.searchParams.set(SERVING_GRANT_QUERY_PARAM, grant)
  return url.href
}

function gatedDownloadUrl(
  c: Context,
  key: string,
  query: Record<string, string>,
  grant: string | null,
  base = enforcingDownloadBase(c),
) {
  if (isFastGatedPath(key))
    return `${base.origin}${base.pathname}${key}${buildGatedQuerySuffix(query, grant)}`
  return gatedDownloadUrlSlow(base, key, query, grant)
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
  if (!r2_path)
    return null

  const includeDeviceId = !usesZoneBandwidth(c)

  if (servingRegionReaderEpoch) {
    const base = enforcingDownloadBase(c)
    const query: Record<string, string> = includeDeviceId ? { key: checksum, device_id: deviceId } : { key: checksum }
    return gatedDownloadUrl(c, r2_path, query, await servingDownloadGrant(c), base)
  }

  const url = new URL(c.req.url)
  const finalPath = BASE_PATH
  const downloadUrl = includeDeviceId
    ? `${url.protocol}//${url.host}/${finalPath}/${r2_path}?key=${checksum}&device_id=${deviceId}`
    : `${url.protocol}//${url.host}/${finalPath}/${r2_path}?key=${checksum}`
  return downloadUrl
}

function manifestUrlParts(c: Context, versionId: number, deviceId: string, grant: string | null, gatedBase: URL | null, includeDeviceId: boolean) {
  if (gatedBase) {
    const gatedQuery: Record<string, string> = includeDeviceId
      ? { key: String(versionId), device_id: deviceId }
      : { key: String(versionId) }
    return {
      basePrefix: `${gatedBase.origin}${gatedBase.pathname}`,
      querySuffix: buildGatedQuerySuffix(gatedQuery, grant),
      gatedQuery,
    }
  }

  const url = new URL(c.req.url)
  return {
    basePrefix: `${url.protocol}//${url.host}/${BASE_PATH}/`,
    querySuffix: includeDeviceId ? `?key=${versionId}&device_id=${deviceId}` : `?key=${versionId}`,
    gatedQuery: null,
  }
}

/** `grant`: servingDownloadGrant(c), resolved by the caller (enforcing builds). */
export function getManifestUrl(c: Context, versionId: number, manifest: { file_name?: string | null, file_hash?: string | null, s3_path?: string | null }[] | null, deviceId: string, grant: string | null = null, preserveFileNames = false): ManifestEntry[] {
  if (!manifest) {
    return []
  }

  // Outside the catch below: an invalid enforcing download base is a 503,
  // not an empty manifest the plugin would read as a healthy answer.
  const gatedBase = servingRegionReaderEpoch ? enforcingDownloadBase(c) : null
  const includeDeviceId = !usesZoneBandwidth(c)
  try {
    const { basePrefix, querySuffix, gatedQuery } = manifestUrlParts(c, versionId, deviceId, grant, gatedBase, includeDeviceId)
    const entries: ManifestEntry[] = []
    for (let i = 0; i < manifest.length; i++) {
      const entry = manifest[i]!
      const s3Path = entry.s3_path
      if (!s3Path)
        continue

      const downloadUrl = gatedBase
        ? (isFastGatedPath(s3Path)
            ? `${basePrefix}${s3Path}${querySuffix}`
            : gatedDownloadUrlSlow(gatedBase, s3Path, gatedQuery!, grant))
        : `${basePrefix}${s3Path}${querySuffix}`

      entries.push({
        file_name: preserveFileNames ? entry.file_name ?? null : normalizeLegacyEncodedManifestFileName(entry.file_name, s3Path),
        file_hash: entry.file_hash as string | null,
        download_url: downloadUrl,
      })
    }
    return entries
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getManifestUrl', error, manifest })
    return []
  }
}
