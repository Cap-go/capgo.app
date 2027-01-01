import type { Context } from 'hono'
import { presignImageUrl } from './image_storage.ts'
import { getEnv } from './utils.ts'

const STORAGE_URL_REGEX = /\/storage\/v1\/object(?:\/(?:public|sign))?\/images\/(.+)$/

export interface ImagePathScope {
  orgId?: string
  userId?: string
  appId?: string
}

function tryDecodeUri(value: string) {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return null
  }
}

/**
 * Decode each path segment independently so a malformed object-key escape
 * cannot hide a percent-encoded `/storage/.../images/` route.
 */
function decodePathnameSegments(pathname: string) {
  return pathname.split('/').map((segment) => {
    if (!segment.includes('%'))
      return segment
    return tryDecodeUri(segment) ?? segment
  }).join('/')
}

/** True when pathname is a Capgo images storage object URL (raw or percent-encoded route). */
function isStorageImagePathname(pathname: string) {
  return STORAGE_URL_REGEX.test(pathname)
    || STORAGE_URL_REGEX.test(decodePathnameSegments(pathname))
}

/**
 * Extract the images object key from a storage pathname.
 * Decode the route for matching when needed, but decode the object key only once.
 * Malformed percent-escapes are rejected (null), not returned as raw URLs.
 */
function extractStorageImageKey(pathname: string) {
  // Reject undecodable escapes in the original pathname (before segment decode).
  if (pathname.split('/').some(segment => segment.includes('%') && tryDecodeUri(segment) === null))
    return null

  const rawMatch = STORAGE_URL_REGEX.exec(pathname)
  if (rawMatch?.[1])
    return tryDecodeUri(rawMatch[1])?.replace(/^\/+/, '') ?? null

  const decodedMatch = STORAGE_URL_REGEX.exec(decodePathnameSegments(pathname))
  if (!decodedMatch?.[1])
    return null
  return decodedMatch[1].replace(/^\/+/, '')
}

function originFromEnvUrl(raw: string) {
  const trimmed = raw.trim()
  if (!trimmed)
    return null
  try {
    return new URL(trimmed).origin
  }
  catch {
    return null
  }
}

let cachedAllowedOriginsPrimary: string | undefined
let cachedAllowedOriginsReplica: string | undefined
let cachedAllowedOrigins: readonly string[] = []

function getCachedStorageAllowedOrigins(c: Context): readonly string[] {
  const primary = getEnv(c, 'SUPABASE_URL')
  const replica = getEnv(c, 'SUPABASE_REPLICATE_URL')
  if (primary === cachedAllowedOriginsPrimary && replica === cachedAllowedOriginsReplica)
    return cachedAllowedOrigins

  const origins: string[] = []
  const primaryOrigin = originFromEnvUrl(primary)
  if (primaryOrigin)
    origins.push(primaryOrigin)
  const replicaOrigin = originFromEnvUrl(replica)
  if (replicaOrigin && replicaOrigin !== primaryOrigin)
    origins.push(replicaOrigin)

  cachedAllowedOriginsPrimary = primary
  cachedAllowedOriginsReplica = replica
  cachedAllowedOrigins = origins
  return origins
}

/**
 * Origins that may host Capgo image objects.
 * Include both primary and replica/gateway hosts so signed/public object URLs
 * round-trip correctly; never treat an empty list as “trust any host”.
 */
export function getStorageAllowedOrigins(c: Context): string[] {
  return [...getCachedStorageAllowedOrigins(c)]
}

export function isSupabaseStorageImageUrl(raw: string) {
  try {
    return isStorageImagePathname(new URL(raw).pathname)
  }
  catch {
    return false
  }
}

/**
 * Normalize a client-supplied icon/logo for persistence.
 * - Owned storage paths → relative object path
 * - True external CDN URLs → absolute URL unchanged
 * - Storage-shaped URLs on unknown/missing origins → reject (null)
 */
export function resolveWritableImageValue(
  raw: string,
  scope: ImagePathScope,
  allowedOrigins: string[],
) {
  const normalized = normalizeImagePath(raw, { allowedOrigins })
  if (raw.includes('://') && !normalized) {
    if (isSupabaseStorageImageUrl(raw))
      return null
    return raw
  }
  return assertAllowedImagePath(normalized, scope)
}

export function normalizeImagePath(
  raw?: string | null,
  options?: { allowedOrigins?: readonly string[] },
) {
  if (!raw)
    return null

  const trimmed = raw.trim()
  if (!trimmed)
    return null

  // Relative object keys have no URL scheme delimiter; skip `new URL()` to avoid
  // throwing and catching thousands of TypeErrors on list responses.
  if (trimmed.includes(':')) {
    try {
      const url = new URL(trimmed)
      const objectKey = extractStorageImageKey(url.pathname)
      if (objectKey) {
        // Require an explicit allow-list; empty list means misconfigured, not open.
        const allowed = options?.allowedOrigins ?? []
        if (!allowed.includes(url.origin))
          return null
        return objectKey
      }
      // External non-storage URL
      return null
    }
    catch {
      // Not a URL
    }
  }

  if (trimmed.startsWith('images/'))
    return trimmed.slice('images/'.length).replace(/^\/+/, '')
  if (trimmed.charCodeAt(0) === 47 /* '/' */)
    return trimmed.replace(/^\/+/, '')
  return trimmed
}

function hasUnsafeImagePathSegments(normalized: string) {
  if (normalized.includes('\0'))
    return true
  let start = 0
  while (start <= normalized.length) {
    const slash = normalized.indexOf('/', start)
    const end = slash === -1 ? normalized.length : slash
    const len = end - start
    if (
      (len === 1 && normalized.charCodeAt(start) === 46 /* '.' */)
      || (len === 2 && normalized.charCodeAt(start) === 46 && normalized.charCodeAt(start + 1) === 46)
    ) {
      return true
    }
    if (slash === -1)
      break
    start = slash + 1
  }
  return false
}

/**
 * Image objects must live under a caller-owned prefix:
 * - user avatar: `{userId}/...`
 * - org logo: `org/{orgId}/logo/...` (org-only scope never signs app icons)
 * - app icon: `org/{orgId}/{appId}/...` (app scope never signs sibling apps)
 */
export function isAllowedImagePath(normalized: string, scope: ImagePathScope) {
  if (!normalized || !normalized.includes('/') || hasUnsafeImagePathSegments(normalized))
    return false

  if (scope.userId && normalized.startsWith(`${scope.userId}/`))
    return true
  if (scope.orgId) {
    if (scope.appId)
      return normalized.startsWith(`org/${scope.orgId}/${scope.appId}/`)
    return normalized.startsWith(`org/${scope.orgId}/logo/`)
  }

  return false
}

export function assertAllowedImagePath(normalized: string | null, scope: ImagePathScope) {
  if (!normalized || !isAllowedImagePath(normalized, scope))
    return null
  return normalized
}

export async function createSignedImageUrl(
  c: Context,
  rawPath?: string | null,
  scope?: ImagePathScope,
  options?: { allowedOrigins?: readonly string[] },
) {
  if (!rawPath)
    return null

  let normalized: string | null

  // Absolute non-storage / foreign-host URLs are returned unchanged (no admin signing).
  if (rawPath.includes('://')) {
    const allowedOrigins = options?.allowedOrigins ?? getCachedStorageAllowedOrigins(c)
    try {
      const url = new URL(rawPath)
      const isOurStoragePath = isStorageImagePathname(url.pathname)
        && allowedOrigins.includes(url.origin)
      if (!isOurStoragePath)
        return rawPath
      normalized = extractStorageImageKey(url.pathname)
    }
    catch {
      return rawPath
    }
  }
  else {
    normalized = normalizeImagePath(
      rawPath,
      rawPath.includes(':')
        ? { allowedOrigins: options?.allowedOrigins ?? getCachedStorageAllowedOrigins(c) }
        : undefined,
    )
  }

  // Every images object key requires a matching ownership scope before signing.
  if (!normalized || !scope || !isAllowedImagePath(normalized, scope))
    return null

  try {
    return await presignImageUrl(c, normalized)
  }
  catch {
    return null
  }
}
