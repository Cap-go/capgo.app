import type { Context } from 'hono'
import type { RateLimitStatus } from './rate_limit.ts'
import { CacheHelper } from './cache.ts'
import { cloudlog } from './logging.ts'
import { getClientIP } from './rate_limit.ts'
import { getEnv } from './utils.ts'
import { buildRateLimitInfo } from './rateLimitInfo.ts'
import { setSnippetIpLimitHeader } from './snippetEdgeAnswer.ts'

const UPDATE_ENUMERATION_SLOT_PATH = '/rate-limit/update-enumeration/slot'
const UPDATE_ENUMERATION_LIMIT_PATH = '/rate-limit/update-enumeration/limited'
const UPDATE_ENUMERATION_TTL_SECONDS = 60 * 15
const UPDATE_ENUMERATION_SLOT_MEMORY_TTL_MS = 10 * 60 * 1000
const UPDATE_ENUMERATION_SLOT_MEMORY_MAX_ENTRIES = 20_000
const DEFAULT_UPDATE_ENUMERATION_MISS_LIMIT = 5
const UPDATE_ENUMERATION_SLOT_MULTIPLIER = 4
export const UPDATE_ENUMERATION_HMAC_KEY_CACHE_MAX_ENTRIES = 8
export const UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES = 4_096
export const UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH = 256

const textEncoder = new TextEncoder()
const HEX_BYTE_TABLE = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

interface CachedHmacKeyEntry {
  id: number
  key: Promise<CryptoKey>
}

// Bounded per-isolate LRU of imported HMAC-SHA256 CryptoKeys keyed by secret.
// Each distinct secret entry gets a monotonic id so hash cache keys stay compact,
// collision-free across arbitrary secret strings, and avoid duplicating raw secrets.
const hmacKeyCache = new Map<string, CachedHmacKeyEntry>()
let nextHmacSecretId = 1

// Bounded per-isolate LRU of deterministic app_id hashes keyed by
// `<secretId>:<normalizedAppId>` (`0:` for the unkeyed SHA-256 fallback).
const appIdHashCache = new Map<string, string>()

// Bounded in-isolate LRU of `(cacheHost, ip, slot)` keys already written to
// Cache API and confirmed non-limited. Repeat misses from a legitimate on-prem
// app behind the same IP skip the 20-way slot fan-out while still checking the
// IP-wide limit marker first so cross-isolate bans apply immediately.
const seenMissSlots = new Map<string, number>()

function hasFreshSeenMissSlot(slotUrl: string, nowMs: number): boolean {
  const expiresAt = seenMissSlots.get(slotUrl)
  if (expiresAt === undefined)
    return false
  if (expiresAt <= nowMs) {
    seenMissSlots.delete(slotUrl)
    return false
  }
  seenMissSlots.delete(slotUrl)
  seenMissSlots.set(slotUrl, expiresAt)
  return true
}

function rememberSeenMissSlot(slotUrl: string, nowMs: number): void {
  if (seenMissSlots.has(slotUrl))
    seenMissSlots.delete(slotUrl)
  seenMissSlots.set(slotUrl, nowMs + UPDATE_ENUMERATION_SLOT_MEMORY_TTL_MS)
  if (seenMissSlots.size > UPDATE_ENUMERATION_SLOT_MEMORY_MAX_ENTRIES) {
    const oldest = seenMissSlots.keys().next().value
    if (oldest !== undefined)
      seenMissSlots.delete(oldest)
  }
}

export function resetUpdateEnumerationMemoryForTests(): void {
  seenMissSlots.clear()
  hmacKeyCache.clear()
  appIdHashCache.clear()
  nextHmacSecretId = 1
}

export function getUpdateEnumerationHashCacheStatsForTests() {
  return {
    hmacKeyCacheSize: hmacKeyCache.size,
    appIdHashCacheSize: appIdHashCache.size,
  }
}

interface UpdateEnumerationSlotData {
  resetAt: number
}

interface UpdateEnumerationLimitData {
  resetAt: number
}

interface UpdateEnumerationMissState {
  count: number
  resetAt?: number
}

function getUpdateEnumerationMissLimit(c: Context) {
  const envLimit = getEnv(c, 'RATE_LIMIT_UPDATE_ENUMERATION_MISSES')
  if (envLimit) {
    const parsed = Number.parseInt(envLimit, 10)
    if (!Number.isNaN(parsed) && parsed > 0)
      return parsed
  }
  return DEFAULT_UPDATE_ENUMERATION_MISS_LIMIT
}

function getUpdateEnumerationHashSecret(c: Context) {
  return getEnv(c, 'RATE_LIMIT_UPDATE_ENUMERATION_HASH_SECRET')
    || getEnv(c, 'JWT_SECRET')
    || getEnv(c, 'API_SECRET')
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = ''
  for (let i = 0; i < bytes.length; i++)
    hex += HEX_BYTE_TABLE[bytes[i]]
  return hex
}

function getCachedAppIdHash(cacheKey: string): string | undefined {
  const cached = appIdHashCache.get(cacheKey)
  if (cached === undefined)
    return undefined
  appIdHashCache.delete(cacheKey)
  appIdHashCache.set(cacheKey, cached)
  return cached
}

function setCachedAppIdHash(cacheKey: string, hash: string): void {
  if (appIdHashCache.has(cacheKey))
    appIdHashCache.delete(cacheKey)
  appIdHashCache.set(cacheKey, hash)
  if (appIdHashCache.size > UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_ENTRIES) {
    const oldest = appIdHashCache.keys().next().value
    if (oldest !== undefined)
      appIdHashCache.delete(oldest)
  }
}

function getOrImportHmacKey(secret: string): CachedHmacKeyEntry {
  const existing = hmacKeyCache.get(secret)
  if (existing) {
    if (hmacKeyCache.size > 1) {
      hmacKeyCache.delete(secret)
      hmacKeyCache.set(secret, existing)
    }
    return existing
  }

  const entry: CachedHmacKeyEntry = {
    id: nextHmacSecretId++,
    key: crypto.subtle.importKey(
      'raw',
      textEncoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    ).catch((error) => {
      if (hmacKeyCache.get(secret) === entry)
        hmacKeyCache.delete(secret)
      throw error
    }),
  }

  hmacKeyCache.set(secret, entry)
  if (hmacKeyCache.size > UPDATE_ENUMERATION_HMAC_KEY_CACHE_MAX_ENTRIES) {
    const oldest = hmacKeyCache.keys().next().value
    if (oldest !== undefined)
      hmacKeyCache.delete(oldest)
  }
  return entry
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value))
  return bytesToHex(new Uint8Array(digest))
}

async function hmacSha256Hex(value: string, key: CryptoKey): Promise<string> {
  const digest = await crypto.subtle.sign('HMAC', key, textEncoder.encode(value))
  return bytesToHex(new Uint8Array(digest))
}

export async function hashUpdateEnumerationAppId(c: Context, appId: string): Promise<string> {
  const normalized = appId.trim().toLowerCase()
  const shouldCacheHash = normalized.length <= UPDATE_ENUMERATION_APP_ID_HASH_CACHE_MAX_LENGTH
  const secret = getUpdateEnumerationHashSecret(c)
  if (secret) {
    const keyEntry = getOrImportHmacKey(secret)
    if (!shouldCacheHash)
      return hmacSha256Hex(normalized, await keyEntry.key)

    const cacheKey = `${keyEntry.id}:${normalized}`
    const cached = getCachedAppIdHash(cacheKey)
    if (cached !== undefined)
      return cached

    const hash = await hmacSha256Hex(normalized, await keyEntry.key)
    setCachedAppIdHash(cacheKey, hash)
    return hash
  }

  if (!shouldCacheHash)
    return sha256Hex(normalized)

  const cacheKey = `0:${normalized}`
  const cached = getCachedAppIdHash(cacheKey)
  if (cached !== undefined)
    return cached

  const hash = await sha256Hex(normalized)
  setCachedAppIdHash(cacheKey, hash)
  return hash
}

function getUpdateEnumerationSlotCount(limit: number) {
  return limit * UPDATE_ENUMERATION_SLOT_MULTIPLIER
}

function getUpdateEnumerationSlot(appIdHash: string, slotCount: number) {
  const prefix = appIdHash.slice(0, 8)
  return (Number.parseInt(prefix, 16) % slotCount).toString()
}

function buildUpdateEnumerationCacheEntry(c: Context) {
  const ip = getClientIP(c)
  if (ip === 'unknown') {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Update enumeration guard skipped: unknown IP',
    })
    return null
  }

  const helper = new CacheHelper(c)
  return { helper, ip }
}

function buildUpdateEnumerationSlotRequest(helper: CacheHelper, ip: string, slot: string) {
  return helper.buildRequest(UPDATE_ENUMERATION_SLOT_PATH, { ip, slot })
}

function buildUpdateEnumerationLimitRequest(helper: CacheHelper, ip: string) {
  return helper.buildRequest(UPDATE_ENUMERATION_LIMIT_PATH, { ip })
}

export async function isUpdateEnumerationLimited(c: Context): Promise<RateLimitStatus> {
  try {
    const cacheEntry = buildUpdateEnumerationCacheEntry(c)
    if (!cacheEntry)
      return { limited: false }

    const existingLimit = await cacheEntry.helper.matchJson<UpdateEnumerationLimitData>(
      buildUpdateEnumerationLimitRequest(cacheEntry.helper, cacheEntry.ip),
    )
    if (existingLimit)
      return { limited: true, resetAt: existingLimit.resetAt }
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Update enumeration guard limit read failed',
      error,
    })
  }

  return { limited: false }
}

/**
 * Repeat here a limit another data center's worker just applied to this IP, so
 * isUpdateEnumerationLimited sees it in this one too (cloudflare_workers/plugin/near.ts).
 */
export async function rememberUpdateEnumerationLimit(c: Context, resetAt: number): Promise<void> {
  const ttlSeconds = Math.min(Math.ceil((resetAt - Date.now()) / 1000), UPDATE_ENUMERATION_TTL_SECONDS)
  const cacheEntry = buildUpdateEnumerationCacheEntry(c)
  if (!cacheEntry || ttlSeconds <= 0)
    return
  await cacheEntry.helper.putJson(buildUpdateEnumerationLimitRequest(cacheEntry.helper, cacheEntry.ip), { resetAt }, ttlSeconds, { timeoutMs: 200 })
}

async function countOccupiedMissSlots(c: Context, helper: CacheHelper, ip: string, slotCount: number): Promise<UpdateEnumerationMissState> {
  const slotRequests = Array.from({ length: slotCount }, (_, index) => (
    buildUpdateEnumerationSlotRequest(helper, ip, index.toString())
  ))

  try {
    const slots = await Promise.all(slotRequests.map(request => helper.matchJson<UpdateEnumerationSlotData>(request)))
    let count = 0
    let resetAt: number | undefined
    for (const slot of slots) {
      if (!slot)
        continue
      count += 1
      if (!resetAt || slot.resetAt > resetAt)
        resetAt = slot.resetAt
    }
    return { count, resetAt }
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Update enumeration guard slot read failed',
      error,
    })
    return { count: 0 }
  }
}

export async function recordUpdateEnumerationMiss(c: Context, appId: string): Promise<RateLimitStatus> {
  if (!appId?.trim())
    return { limited: false }

  const limit = getUpdateEnumerationMissLimit(c)
  const slotCount = getUpdateEnumerationSlotCount(limit)
  const resetAt = Date.now() + UPDATE_ENUMERATION_TTL_SECONDS * 1000
  let cacheEntry: ReturnType<typeof buildUpdateEnumerationCacheEntry>
  let appIdHash: string
  let slot: string
  let missState: UpdateEnumerationMissState

  try {
    cacheEntry = buildUpdateEnumerationCacheEntry(c)
    if (!cacheEntry)
      return { limited: false }

    const limitRequest = buildUpdateEnumerationLimitRequest(cacheEntry.helper, cacheEntry.ip)
    const existingLimit = await cacheEntry.helper.matchJson<UpdateEnumerationLimitData>(limitRequest)
    if (existingLimit)
      return { limited: true, resetAt: existingLimit.resetAt }

    appIdHash = await hashUpdateEnumerationAppId(c, appId)
    slot = getUpdateEnumerationSlot(appIdHash, slotCount)

    // Slot markers are idempotent writes. Concurrent misses cannot overwrite a
    // shared counter, and the keyed hash prevents useful precomputed slot collisions.
    const slotRequest = buildUpdateEnumerationSlotRequest(cacheEntry.helper, cacheEntry.ip, slot)
    const nowMs = Date.now()
    if (hasFreshSeenMissSlot(slotRequest.url, nowMs))
      return { limited: false }

    await cacheEntry.helper.putJson(slotRequest, { resetAt }, UPDATE_ENUMERATION_TTL_SECONDS)
    missState = await countOccupiedMissSlots(c, cacheEntry.helper, cacheEntry.ip, slotCount)
    if (missState.count < limit)
      rememberSeenMissSlot(slotRequest.url, nowMs)
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Update enumeration guard failed while recording miss',
      error,
    })
    return { limited: false }
  }

  const limited = missState.count >= limit
  if (limited) {
    await cacheEntry.helper.putJson(
      buildUpdateEnumerationLimitRequest(cacheEntry.helper, cacheEntry.ip),
      { resetAt: missState.resetAt ?? resetAt },
      UPDATE_ENUMERATION_TTL_SECONDS,
    )
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Recorded update enumeration miss',
    appIdHash: appIdHash.slice(0, 12),
    slot,
    count: missState.count,
    limit,
    limited,
  })

  return { limited, resetAt: missState.resetAt }
}

/**
 * IP-scoped enumeration block disguised as on_premise_app (oracle-safe).
 * Must not use public Cache-Control — that would let the snippet cache the 429
 * under the requested app_id and serve it to every client of a valid app.
 */
export function updateEnumerationLimitedResponse(c: Context, resetAt?: number) {
  const resolvedResetAt = (typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > Date.now())
    ? resetAt
    : Date.now() + UPDATE_ENUMERATION_TTL_SECONDS * 1000
  const moreInfo = buildRateLimitInfo(resolvedResetAt)
  const retryAfterSeconds = typeof moreInfo.retryAfterSeconds === 'number'
    ? moreInfo.retryAfterSeconds
    : UPDATE_ENUMERATION_TTL_SECONDS

  c.header('Retry-After', String(Math.max(0, Math.floor(retryAfterSeconds))))
  c.header('X-RateLimit-Reset', String(Math.ceil(resolvedResetAt / 1000)))
  c.header('Cache-Control', 'private, no-store')
  setSnippetIpLimitHeader(c, resolvedResetAt)

  return c.json({
    error: 'on_premise_app',
    message: 'On-premise app detected',
    moreInfo,
  }, 429)
}
