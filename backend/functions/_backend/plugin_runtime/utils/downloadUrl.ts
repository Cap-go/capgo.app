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

function hasDotPathSegment(key: string): boolean {
  return key === '.'
    || key === '..'
    || key.startsWith('./')
    || key.startsWith('../')
    || key.endsWith('/.')
    || key.endsWith('/..')
    || key.includes('/./')
    || key.includes('/../')
}

function isAlreadyUrlPathSafe(key: string): boolean {
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i)
    // Characters left unencoded by encodeURIComponent plus '/' segment separator:
    // A-Z, a-z, 0-9, -, ., /, _, !, ', (, ), *, ~
    if (
      (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57)
      || (code >= 65 && code <= 90)
      || code === 47
      || code === 45
      || code === 46
      || code === 95
      || code === 33
      || code === 126
      || (code >= 39 && code <= 42)
    ) {
      continue
    }
    return false
  }
  return true
}

function encodeGatedPathSegments(key: string): string {
  if (isAlreadyUrlPathSafe(key))
    return key
  return key.split('/').map(encodeURIComponent).join('/')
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

function formatGatedDownloadUrl(baseHref: string, key: string, querySuffix: string): string {
  const encodedPath = encodeGatedPathSegments(key)
  if (hasDotPathSegment(key)) {
    const url = new URL(baseHref)
    url.pathname += encodedPath
    url.search = querySuffix
    return url.href
  }
  return `${baseHref}${encodedPath}${querySuffix}`
}

function gatedDownloadUrl(c: Context, key: string, query: Record<string, string>, grant: string | null, base = enforcingDownloadBase(c)) {
  return formatGatedDownloadUrl(base.href, key, buildGatedQuerySuffix(query, grant))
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
    const signKey = versionId
    let gatedBaseHref = ''
    let gatedQuerySuffix = ''
    let standardPrefix = ''
    let standardQuerySuffix = ''

    if (gatedBase) {
      gatedBaseHref = gatedBase.href
      const params = new URLSearchParams()
      params.set('key', String(signKey))
      if (includeDeviceId)
        params.set('device_id', deviceId)
      if (grant)
        params.set(SERVING_GRANT_QUERY_PARAM, grant)
      gatedQuerySuffix = `?${params.toString()}`
    }
    else {
      const url = new URL(c.req.url)
      standardPrefix = `${url.protocol}//${url.host}/${BASE_PATH}/`
      standardQuerySuffix = includeDeviceId
        ? `?key=${signKey}&device_id=${deviceId}`
        : `?key=${signKey}`
    }

    const entries: ManifestEntry[] = []
    for (let i = 0; i < manifest.length; i++) {
      const entry = manifest[i]
      const s3Path = entry.s3_path
      if (!s3Path)
        continue

      entries.push({
        file_name: normalizeLegacyEncodedManifestFileName(entry.file_name, s3Path),
        file_hash: entry.file_hash as string | null,
        download_url: gatedBase
          ? formatGatedDownloadUrl(gatedBaseHref, s3Path, gatedQuerySuffix)
          : `${standardPrefix}${s3Path}${standardQuerySuffix}`,
      })
    }
    return entries
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getManifestUrl', error, manifest })
    return []
  }
}
