import type { Context } from 'hono'
import { CacheHelper } from './cache.ts'
import { cloudlog } from './logging.ts'
import { getClientIP } from './rate_limit.ts'
import { getEnv } from './utils.ts'

// Cache path for operation-level rate limiting (short per-second window)
const CHANNEL_SELF_OP_RATE_PATH = '/.channel-self-op-rate'
// Cache path for same-channel rate limiting (1 second for identical sets)
const CHANNEL_SELF_SAME_SET_PATH = '/.channel-self-same-set'
// Cache path for IP-based rate limiting (per minute)
const CHANNEL_SELF_IP_RATE_PATH = '/.channel-self-ip-rate'

// TTL for operation-level rate limit (1 second)
const OP_RATE_TTL_SECONDS = 1
// Operation-level rate limit per second
const OP_RATE_LIMIT_PER_SECOND = 10
// TTL for same channel set rate limit (1 second)
const SAME_SET_RATE_TTL_SECONDS = 1
// TTL for IP-based rate limit (per minute)
const IP_RATE_TTL_SECONDS = 60

// Default limit - high enough to tolerate NAT/shared IPs while mitigating spoofing abuse
const DEFAULT_IP_RATE_LIMIT = 1000

// Operation types for channel self
export type ChannelSelfOperation = 'set' | 'get' | 'delete' | 'list'

interface RateLimitEntry {
  timestamp: number
}

interface RateLimitCounter {
  count: number
  resetAt?: number
}

type OperationRateLimitCache = RateLimitCounter | RateLimitEntry

export interface ChannelSelfRateLimitStatus {
  limited: boolean
  resetAt?: number
  prefetchedOpCounter?: OperationRateLimitCache | null
}

export interface ChannelSelfIPRateLimitStatus extends ChannelSelfRateLimitStatus {
  ip?: string
  prefetchedIpCounter?: RateLimitCounter | null
}

function buildOperationRateRequest(helper: CacheHelper, appId: string, deviceId: string, operation: ChannelSelfOperation) {
  return helper.buildRequest(CHANNEL_SELF_OP_RATE_PATH, {
    app_id: appId,
    device_id: deviceId,
    op: operation,
  })
}

function buildSameSetRequest(helper: CacheHelper, appId: string, deviceId: string, channel: string) {
  return helper.buildRequest(CHANNEL_SELF_SAME_SET_PATH, {
    app_id: appId,
    device_id: deviceId,
    channel,
  })
}

function buildIpRateRequest(helper: CacheHelper, appId: string, ip: string) {
  return helper.buildRequest(CHANNEL_SELF_IP_RATE_PATH, {
    app_id: appId,
    ip,
  })
}

function getRateLimitWindowSeconds(resetAt: number, now: number): number {
  return Math.max(1, Math.ceil((resetAt - now) / 1000))
}

function getLegacyResetAt(timestamp: number, now: number): number | undefined {
  const resetAt = timestamp + OP_RATE_TTL_SECONDS * 1000
  return resetAt > now ? resetAt : undefined
}

function getChannelSelfIpRateLimit(c: Context): number {
  const envLimit = getEnv(c, 'RATE_LIMIT_CHANNEL_SELF_IP')
  if (envLimit) {
    const parsed = Number.parseInt(envLimit, 10)
    if (!Number.isNaN(parsed) && parsed > 0)
      return parsed
  }
  return DEFAULT_IP_RATE_LIMIT
}

/**
 * Check if a device should be rate limited for a channel operation.
 *
 * Rate limiting rules:
 * 1. Same device+app+operation cannot be done more than 10 times per second
 * 2. For 'set' operation: Same device+app+channel combination cannot be set more than once in 1 second
 *
 * @returns true if the request should be rate limited, false otherwise
 */
export async function isChannelSelfRateLimited(
  c: Context,
  appId: string,
  deviceId: string,
  operation: ChannelSelfOperation,
  channel?: string,
): Promise<ChannelSelfRateLimitStatus> {
  // Note: We don't check helper.available here because it's set asynchronously.
  // The matchJson/putJson methods internally await cache initialization via ensureCache().
  const helper = new CacheHelper(c)
  const opRateRequest = buildOperationRateRequest(helper, appId, deviceId, operation)
  const sameSetRequest = operation === 'set' && channel
    ? buildSameSetRequest(helper, appId, deviceId, channel)
    : null

  const [cached, cachedSet] = sameSetRequest
    ? await Promise.all([
        helper.matchJson<OperationRateLimitCache>(opRateRequest),
        helper.matchJson<RateLimitEntry>(sameSetRequest),
      ])
    : [await helper.matchJson<OperationRateLimitCache>(opRateRequest), null]

  let prefetchedOpCounter: OperationRateLimitCache | null = cached
  if (cached) {
    const now = Date.now()
    const isCounter = 'count' in cached
    const resetAt = isCounter ? cached.resetAt : getLegacyResetAt(cached.timestamp, now)
    const count = isCounter ? cached.count : 1
    if (typeof resetAt === 'number' && resetAt > now) {
      if (count >= OP_RATE_LIMIT_PER_SECOND)
        return { limited: true, resetAt, prefetchedOpCounter }
      if (!isCounter) {
        const ttlSeconds = getRateLimitWindowSeconds(resetAt, now)
        const migratedEntry: RateLimitCounter = { count, resetAt }
        prefetchedOpCounter = migratedEntry
        try {
          await helper.putJson(opRateRequest, migratedEntry, ttlSeconds)
        }
        catch (error) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'Failed to migrate legacy channel-self op rate limit entry',
            app_id: appId,
            device_id: deviceId,
            op: operation,
            error,
          })
        }
      }
    }
  }

  // For 'set' operation: also check same-set rate limit (same device+app+channel within 1 second)
  if (cachedSet) {
    // Same exact set was done within the last 1 second - rate limit
    return {
      limited: true,
      resetAt: cachedSet.timestamp + SAME_SET_RATE_TTL_SECONDS * 1000,
      prefetchedOpCounter,
    }
  }

  return { limited: false, prefetchedOpCounter }
}

/**
 * Check if a request should be rate limited by IP address.
 * This is a second-layer limit to mitigate device_id spoofing abuse.
 */
export async function isChannelSelfIPRateLimited(
  c: Context,
  appId: string,
): Promise<ChannelSelfIPRateLimitStatus> {
  const ip = getClientIP(c)
  if (ip === 'unknown') {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'IP rate limit skipped: unknown IP',
      app_id: appId,
    })
    return { limited: false }
  }

  const helper = new CacheHelper(c)
  const ipRateRequest = buildIpRateRequest(helper, appId, ip)
  const cached = await helper.matchJson<RateLimitCounter>(ipRateRequest)
  if (!cached) {
    return { limited: false, ip, prefetchedIpCounter: null }
  }

  const limit = getChannelSelfIpRateLimit(c)
  const limited = cached.count >= limit
  return { limited, resetAt: cached.resetAt, ip, prefetchedIpCounter: cached }
}

/**
 * Check IP-based rate limiting and log when limited.
 */
export async function checkChannelSelfIPRateLimit(
  c: Context,
  appId: string,
  logMessage: string,
): Promise<ChannelSelfIPRateLimitStatus> {
  const status = await isChannelSelfIPRateLimited(c, appId)
  if (status.limited) {
    cloudlog({
      requestId: c.get('requestId'),
      message: logMessage,
      app_id: appId,
      ip: status.ip,
    })
  }
  return status
}

/**
 * Record a channel operation for rate limiting purposes.
 * This is called after processing a request to prevent abuse.
 *
 * Note: This records ALL requests (not just successful ones) to prevent
 * abuse through repeated invalid requests. This is intentional for spam protection.
 */
export async function recordChannelSelfRequest(
  c: Context,
  appId: string,
  deviceId: string,
  operation: ChannelSelfOperation,
  channel?: string,
  prefetchedOpCounter?: OperationRateLimitCache | null,
): Promise<void> {
  const timestamp = Date.now()
  const entry: RateLimitEntry = { timestamp }

  // Record operation-level rate limit (allows up to 10 operations per second)
  const helper = new CacheHelper(c)
  const opRateRequest = buildOperationRateRequest(helper, appId, deviceId, operation)
  const existing = prefetchedOpCounter !== undefined
    ? prefetchedOpCounter
    : await helper.matchJson<OperationRateLimitCache>(opRateRequest)
  const now = Date.now()
  let resetAt = now + OP_RATE_TTL_SECONDS * 1000
  let count = 1
  if (existing) {
    if ('count' in existing) {
      if (typeof existing.resetAt === 'number' && existing.resetAt > now) {
        resetAt = existing.resetAt
        count = existing.count + 1
      }
    }
    else {
      const legacyResetAt = getLegacyResetAt(existing.timestamp, now)
      if (legacyResetAt) {
        resetAt = legacyResetAt
        count = 2
      }
    }
  }

  const ttlSeconds = getRateLimitWindowSeconds(resetAt, now)
  const opCounter: RateLimitCounter = { count, resetAt }

  // For 'set' operation: also record same-set rate limit (1 second TTL) in parallel
  if (operation === 'set' && channel) {
    const sameSetRequest = buildSameSetRequest(helper, appId, deviceId, channel)
    await Promise.all([
      helper.putJson(opRateRequest, opCounter, ttlSeconds),
      helper.putJson(sameSetRequest, entry, SAME_SET_RATE_TTL_SECONDS),
    ])
    return
  }

  await helper.putJson(opRateRequest, opCounter, ttlSeconds)
}

/**
 * Record an IP-based request for rate limiting purposes.
 */
export async function recordChannelSelfIPRequest(
  c: Context,
  appId: string,
  prefetched?: { ip?: string, existing?: RateLimitCounter | null },
): Promise<void> {
  const ip = prefetched?.ip ?? getClientIP(c)
  if (ip === 'unknown')
    return

  const helper = new CacheHelper(c)
  const ipRateRequest = buildIpRateRequest(helper, appId, ip)
  const existing = prefetched && prefetched.existing !== undefined
    ? prefetched.existing
    : await helper.matchJson<RateLimitCounter>(ipRateRequest)
  const now = Date.now()
  const inWindow = typeof existing?.resetAt === 'number' && existing.resetAt > now
  const resetAt = inWindow ? (existing.resetAt as number) : now + IP_RATE_TTL_SECONDS * 1000
  const newData: RateLimitCounter = {
    count: inWindow ? (existing?.count ?? 0) + 1 : 1,
    resetAt,
  }
  const ttlSeconds = getRateLimitWindowSeconds(resetAt, now)

  await helper.putJson(ipRateRequest, newData, ttlSeconds)
}
