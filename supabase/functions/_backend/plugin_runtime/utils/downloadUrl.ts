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

const EXPIRATION_SECONDS = 604800
const BASE_PATH = 'files/read/attachments'
const LOCAL_DEFAULT_HOST = 'localhost:54321'

/**
 * Returns the first value from a potentially comma-separated forwarded header.
 */
function firstForwardedHeaderValue(value: string | undefined): string | undefined {
  if (!value)
    return undefined
  return value.split(',')[0]?.trim() || undefined
}

/**
 * Rewrites edge-runtime internal hosts to externally reachable hosts for local development.
 */
function rewriteLocalEdgeRuntimeUrl(url: URL, c: Context): { url: URL, finalPath: string } {
  let finalPath = BASE_PATH

  // When running on Supabase Edge Runtime, the request host can be the internal container.
  // Build URLs using the externally visible host/port from forwarded headers when possible.
  if (url.host.endsWith(':8081') && url.hostname.startsWith('supabase_edge_runtime_')) {
    const forwardedHost = firstForwardedHeaderValue(c.req.header('X-Forwarded-Host'))
    const forwardedPort = firstForwardedHeaderValue(c.req.header('X-Forwarded-Port'))
    const forwardedProto = firstForwardedHeaderValue(c.req.header('X-Forwarded-Proto'))

    if (forwardedHost) {
      url.host = forwardedHost.includes(':') ? forwardedHost : `${forwardedHost}:${forwardedPort || '54321'}`
      if (forwardedProto)
        url.protocol = `${forwardedProto}:`
    }
    else {
      // Preserve the old behavior: if we cannot determine the public host, fall back to localhost.
      url.host = forwardedPort ? `localhost:${forwardedPort}` : LOCAL_DEFAULT_HOST
      if (forwardedProto)
        url.protocol = `${forwardedProto}:`
    }

    finalPath = `functions/v1/${BASE_PATH}`
  }

  return { url, finalPath }
}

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

  if (servingRegionReaderEpoch) {
    const base = enforcingDownloadBase(c)
    return gatedDownloadUrl(c, r2_path, { key: checksum, device_id: deviceId }, await servingDownloadGrant(c), base)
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
  const { finalPath } = rewriteLocalEdgeRuntimeUrl(url, c)
  const downloadUrl = `${url.protocol}//${url.host}/${finalPath}/${r2_path}?key=${checksum}&device_id=${deviceId}`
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
  try {
    const url = new URL(c.req.url)
    const { finalPath } = rewriteLocalEdgeRuntimeUrl(url, c)
    const signKey = versionId

    return manifest.map((entry) => {
      if (!entry.s3_path)
        return null

      return {
        file_name: normalizeLegacyEncodedManifestFileName(entry.file_name, entry.s3_path),
        file_hash: entry.file_hash,
        download_url: gatedBase
          ? gatedDownloadUrl(c, entry.s3_path, { key: String(signKey), device_id: deviceId }, grant, gatedBase)
          : `${url.protocol}//${url.host}/${finalPath}/${entry.s3_path}?key=${signKey}&device_id=${deviceId}`,
      }
    }).filter(entry => entry !== null) as ManifestEntry[]
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getManifestUrl', error, manifest })
    return []
  }
}
