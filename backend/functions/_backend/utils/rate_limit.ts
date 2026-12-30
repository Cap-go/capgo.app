import type { Context } from 'hono'
import { CacheHelper } from './cache.ts'
import { cloudlog } from './logging.ts'
import { getEnv } from './utils.ts'

// Cache TTL constants (in seconds)
const FAILED_AUTH_TTL = 60 * 15 // 15 minutes block for failed auth attempts
const API_KEY_RATE_LIMIT_TTL = 60 // 1 minute window for API key rate limiting

// Default limits - set high to catch only severe abuse, not normal usage
const DEFAULT_FAILED_AUTH_LIMIT = 20 // 20 failed attempts before blocking (catches brute force, allows mistakes)
const DEFAULT_API_KEY_RATE_LIMIT = 2000 // 2000 requests per minute per API key (catches infinite loops)
const DEFAULT_UPLOAD_API_KEY_RATE_LIMIT = 20000 // 20000 upload requests per minute per API key (supports large bundles)
const FAILED_AUTH_PATH = '/rate-limit/failed-auth'
const FAILED_ACCOUNT_AUTH_PATH = '/rate-limit/failed-auth-account'
const API_KEY_RATE_LIMIT_PATH = '/rate-limit/apikey'
const UPLOAD_API_KEY_RATE_LIMIT_PATH = '/rate-limit/apikey-upload'
const CAPTCHA_FALLBACK_IP_PATH = '/rate-limit/captcha-fallback-ip'
const CAPTCHA_FALLBACK_EMAIL_PATH = '/rate-limit/captcha-fallback-email'
const CAPTCHA_FALLBACK_TTL = 60 * 60
const DEFAULT_CAPTCHA_FALLBACK_IP_LIMIT = 8
const DEFAULT_CAPTCHA_FALLBACK_EMAIL_LIMIT = 4

interface RateLimitData {
  count: number
  resetAt?: number
}

export interface RateLimitStatus {
  limited: boolean
  resetAt?: number
}

export type APIKeyRateLimitScope = 'default' | 'upload'

/**
 * Get the client IP address from the request.
 * Cloudflare Workers provide the client IP in cf-connecting-ip header.
 * Returns 'unknown' if no IP headers are found - callers should handle this case.
 */
export function getClientIP(c: Context): string {
  // Cloudflare Workers provide the real client IP
  const cfConnectingIp = c.req.header('cf-connecting-ip')
  if (cfConnectingIp)
    return cfConnectingIp

  // Fallback to x-forwarded-for (less reliable but common)
  const forwardedFor = c.req.header('x-forwarded-for')
  if (forwardedFor) {
    // Take the first IP in the chain (original client)
    return forwardedFor.split(',')[0].trim()
  }

  // Fallback to x-real-ip
  const realIp = c.req.header('x-real-ip')
  if (realIp)
    return realIp

  // If no IP headers found, return unknown
  // Note: In production behind Cloudflare, cf-connecting-ip should always be present
  return 'unknown'
}

function bytesToHex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

async function hashIdentifier(identifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identifier))
  return bytesToHex(new Uint8Array(digest))
}

const GMAIL_RATE_LIMIT_DOMAINS = new Set(['gmail.com', 'googlemail.com'])

export function normalizeRateLimitAccountIdentifier(identifier: string): string {
  const normalized = identifier.trim().toLowerCase()
  const at = normalized.lastIndexOf('@')
  if (at <= 0)
    return normalized

  let local = normalized.slice(0, at)
  let domain = normalized.slice(at + 1)

  const plus = local.indexOf('+')
  if (plus >= 0)
    local = local.slice(0, plus)

  if (GMAIL_RATE_LIMIT_DOMAINS.has(domain)) {
    local = local.replaceAll('.', '')
    domain = 'gmail.com'
  }

  return `${local}@${domain}`
}

async function getAccountRateLimitKey(identifier: string): Promise<string | null> {
  const normalized = normalizeRateLimitAccountIdentifier(identifier)
  if (!normalized)
    return null

  return await hashIdentifier(normalized)
}

function getRateLimitWindowSeconds(resetAt: number, now: number): number {
  return Math.max(1, Math.ceil((resetAt - now) / 1000))
}

function buildResetAt(now = Date.now()) {
  return now + FAILED_AUTH_TTL * 1000
}

/**
 * Check if an IP is rate limited due to failed authentication attempts.
 * Returns true if the IP should be blocked.
 * Note: If cache is unavailable, rate limiting fails open (returns false) to avoid blocking legitimate traffic.
 */
export async function isIPRateLimited(c: Context): Promise<RateLimitStatus> {
  const ip = getClientIP(c)
  if (ip === 'unknown') {
    // Log warning but don't block - in production behind Cloudflare this shouldn't happen
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Rate limit check skipped: unknown IP (missing cf-connecting-ip header)',
    })
    return { limited: false }
  }

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(FAILED_AUTH_PATH, { ip })
  const data = await cacheHelper.matchJson<RateLimitData>(cacheKey)

  // If no data, window expired, or cache unavailable, fail open (don't block)
  if (!data || (typeof data.resetAt === 'number' && data.resetAt <= Date.now()))
    return { limited: false }

  const limit = getFailedAuthLimit(c)
  const isLimited = data.count >= limit

  if (isLimited) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'IP rate limited due to failed auth attempts',
      ip,
      count: data.count,
      limit,
    })
  }

  return { limited: isLimited, resetAt: data.resetAt }
}

/**
 * Record a failed authentication attempt for an IP.
 * Uses a fixed 15-minute window so slow retries do not accumulate across windows
 * or extend an active block. After reaching the configured limit (default 20),
 * the IP will be rate limited until the current window expires.
 * This should be awaited to ensure accurate counting before returning error responses.
 */
export async function recordFailedAuth(c: Context): Promise<void> {
  const ip = getClientIP(c)
  if (ip === 'unknown') {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Failed auth not recorded: unknown IP',
    })
    return
  }

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(FAILED_AUTH_PATH, { ip })
  const existingData = await cacheHelper.matchJson<RateLimitData>(cacheKey)
  const limit = getFailedAuthLimit(c)
  const now = Date.now()
  const windowOpen = typeof existingData?.resetAt === 'number' && existingData.resetAt > now

  // Fixed window: once the limit is reached for this window, do not rewrite or extend it.
  if (windowOpen && existingData.count >= limit)
    return

  const resetAt = windowOpen ? existingData.resetAt! : buildResetAt(now)
  const newData: RateLimitData = {
    count: (windowOpen ? existingData.count : 0) + 1,
    resetAt,
  }

  await cacheHelper.putJson(cacheKey, newData, getRateLimitWindowSeconds(resetAt, now))

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Recorded failed auth attempt',
    ip,
    count: newData.count,
  })
}

/**
 * Clear failed auth attempts for an IP after successful authentication.
 * Uses a 60 second TTL to ensure cache consistency across Cloudflare edge nodes.
 */
export async function clearFailedAuth(c: Context): Promise<void> {
  const ip = getClientIP(c)
  if (ip === 'unknown')
    return

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(FAILED_AUTH_PATH, { ip })

  // Set count to 0 to effectively clear the rate limit
  // Use 60s TTL for cache consistency across Cloudflare edge nodes
  await cacheHelper.putJson(cacheKey, { count: 0 }, 60)
}

/**
 * Check if a specific account is rate limited due to failed authentication attempts.
 * The account identifier is hashed before it is used as a cache key to avoid storing
 * raw email addresses or user IDs in Cache API URLs.
 */
export async function isAccountRateLimited(c: Context, accountIdentifier: string): Promise<RateLimitStatus> {
  const accountKey = await getAccountRateLimitKey(accountIdentifier)
  if (!accountKey) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Account rate limit check skipped: empty account identifier',
    })
    return { limited: false }
  }

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(FAILED_ACCOUNT_AUTH_PATH, { account: accountKey })
  const data = await cacheHelper.matchJson<RateLimitData>(cacheKey)

  if (!data || (typeof data.resetAt === 'number' && data.resetAt <= Date.now()))
    return { limited: false }

  const limit = getFailedAuthLimit(c)
  const isLimited = data.count >= limit

  if (isLimited) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Account rate limited due to failed auth attempts',
      accountKey,
      count: data.count,
      limit,
    })
  }

  return { limited: isLimited, resetAt: data.resetAt }
}

/**
 * Record a failed authentication attempt for a specific account.
 * Uses a fixed 15-minute window and stops rewriting once the limit is reached.
 */
export async function recordFailedAccountAuth(c: Context, accountIdentifier: string): Promise<void> {
  const accountKey = await getAccountRateLimitKey(accountIdentifier)
  if (!accountKey) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Failed account auth not recorded: empty account identifier',
    })
    return
  }

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(FAILED_ACCOUNT_AUTH_PATH, { account: accountKey })
  const existingData = await cacheHelper.matchJson<RateLimitData>(cacheKey)
  const limit = getFailedAuthLimit(c)
  const now = Date.now()
  const windowOpen = typeof existingData?.resetAt === 'number' && existingData.resetAt > now

  // Fixed window: once the limit is reached for this window, do not rewrite or extend it.
  if (windowOpen && existingData.count >= limit)
    return

  const resetAt = windowOpen ? existingData.resetAt! : buildResetAt(now)
  const newData: RateLimitData = {
    count: (windowOpen ? existingData.count : 0) + 1,
    resetAt,
  }

  await cacheHelper.putJson(cacheKey, newData, getRateLimitWindowSeconds(resetAt, now))

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Recorded failed account auth attempt',
    accountKey,
    count: newData.count,
  })
}

/**
 * Clear failed authentication attempts for a specific account after successful authentication.
 */
export async function clearFailedAccountAuth(c: Context, accountIdentifier: string): Promise<void> {
  const accountKey = await getAccountRateLimitKey(accountIdentifier)
  if (!accountKey)
    return

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(FAILED_ACCOUNT_AUTH_PATH, { account: accountKey })

  await cacheHelper.putJson(cacheKey, { count: 0 }, 60)
}

/**
 * Check if an API key is rate limited.
 * Returns true if the API key has exceeded its configured rate limit.
 * Note: If cache is unavailable, rate limiting fails open (returns false).
 */
export async function isAPIKeyRateLimited(c: Context, apiKeyId: number, scope: APIKeyRateLimitScope = 'default'): Promise<RateLimitStatus> {
  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(getAPIKeyRateLimitPath(scope), { id: String(apiKeyId) })
  const data = await cacheHelper.matchJson<RateLimitData>(cacheKey)

  // If no data, window expired, or cache unavailable, fail open (don't block)
  if (!data || (typeof data.resetAt === 'number' && data.resetAt <= Date.now()))
    return { limited: false }

  const limit = getAPIKeyRateLimit(c, scope)
  // Usage is recorded before this check, so the request that brings the count to the limit is still allowed.
  const isLimited = data.count > limit

  if (isLimited) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'API key rate limited',
      apiKeyId,
      scope,
      count: data.count,
      limit,
    })
  }

  return { limited: isLimited, resetAt: data.resetAt }
}

/**
 * Record an API call for rate limiting purposes.
 * Tracks the number of calls per API key within the configured time window.
 * This should be awaited to ensure accurate counting before checking limits.
 */
export async function recordAPIKeyUsage(c: Context, apiKeyId: number, scope: APIKeyRateLimitScope = 'default'): Promise<RateLimitData> {
  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(getAPIKeyRateLimitPath(scope), { id: String(apiKeyId) })
  const existingData = await cacheHelper.matchJson<RateLimitData>(cacheKey)

  // Fixed window: keep the running window's reset time so continued (or rejected) calls cannot extend it.
  const now = Date.now()
  const windowOpen = typeof existingData?.resetAt === 'number' && existingData.resetAt > now
  const limit = getAPIKeyRateLimit(c, scope)
  if (windowOpen && existingData.count > limit)
    return existingData

  const newData: RateLimitData = {
    count: (windowOpen ? existingData.count : 0) + 1,
    resetAt: windowOpen ? existingData.resetAt : now + API_KEY_RATE_LIMIT_TTL * 1000,
  }

  await cacheHelper.putJson(cacheKey, newData, getRateLimitWindowSeconds(newData.resetAt!, now))
  return newData
}

function formatRateLimitPolicy(name: string, quota: number, windowSeconds: number) {
  return `"${name}";q=${quota};w=${windowSeconds}`
}

/**
 * Advertise the per-IP failed-auth policy (draft-ietf-httpapi-ratelimit-headers) before a key is resolved,
 * so 401 responses still tell clients how many bad attempts they get. Replaced once a key authenticates.
 */
export function setFailedAuthRateLimitPolicyHeader(c: Context) {
  c.header('RateLimit-Policy', formatRateLimitPolicy('failed-auth', getFailedAuthLimit(c), FAILED_AUTH_TTL))
}

/**
 * Expose the API key quota (draft-ietf-httpapi-ratelimit-headers) so agents can self-throttle:
 * RateLimit-Policy: "apikey";q=2000;w=60 and RateLimit: "apikey";r=<remaining>;t=<seconds to reset>.
 */
export function setAPIKeyRateLimitHeaders(c: Context, scope: APIKeyRateLimitScope, usage: RateLimitData) {
  const name = scope === 'upload' ? 'apikey-upload' : 'apikey'
  const limit = getAPIKeyRateLimit(c, scope)
  const resetSeconds = usage.resetAt === undefined
    ? API_KEY_RATE_LIMIT_TTL
    : Math.max(0, Math.ceil((usage.resetAt - Date.now()) / 1000))
  c.header('RateLimit-Policy', formatRateLimitPolicy(name, limit, API_KEY_RATE_LIMIT_TTL))
  c.header('RateLimit', `"${name}";r=${Math.max(0, limit - usage.count)};t=${resetSeconds}`)
}

/**
 * Get the failed auth limit from environment or use default (20).
 */
function getFailedAuthLimit(c: Context): number {
  const envLimit = getEnv(c, 'RATE_LIMIT_FAILED_AUTH')
  if (envLimit) {
    const parsed = Number.parseInt(envLimit, 10)
    if (!Number.isNaN(parsed) && parsed > 0)
      return parsed
  }
  return DEFAULT_FAILED_AUTH_LIMIT
}

function getAPIKeyRateLimitPath(scope: APIKeyRateLimitScope) {
  return scope === 'upload' ? UPLOAD_API_KEY_RATE_LIMIT_PATH : API_KEY_RATE_LIMIT_PATH
}

/**
 * Get the API key rate limit from environment or use default (2000/minute).
 */
function getAPIKeyRateLimit(c: Context, scope: APIKeyRateLimitScope): number {
  const envKey = scope === 'upload' ? 'RATE_LIMIT_API_KEY_UPLOAD' : 'RATE_LIMIT_API_KEY'
  const envLimit = getEnv(c, envKey)
  if (envLimit) {
    const parsed = Number.parseInt(envLimit, 10)
    if (!Number.isNaN(parsed) && parsed > 0)
      return parsed
  }
  return scope === 'upload' ? DEFAULT_UPLOAD_API_KEY_RATE_LIMIT : DEFAULT_API_KEY_RATE_LIMIT
}

function buildCaptchaFallbackResetAt(now = Date.now()) {
  return now + CAPTCHA_FALLBACK_TTL * 1000
}

async function readCaptchaFallbackLimit(
  c: Context,
  path: string,
  cachePart: Record<string, string>,
  limit: number,
): Promise<RateLimitStatus> {
  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(path, cachePart)
  const data = await cacheHelper.matchJson<RateLimitData>(cacheKey)
  if (!data || (typeof data.resetAt === 'number' && data.resetAt <= Date.now()))
    return { limited: false }
  const isLimited = data.count >= limit
  return { limited: isLimited, resetAt: data.resetAt }
}

async function incrementCaptchaFallbackLimitAndCheck(
  c: Context,
  path: string,
  cachePart: Record<string, string>,
  limit: number,
): Promise<RateLimitStatus> {
  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(path, cachePart)
  const existingData = await cacheHelper.matchJson<RateLimitData>(cacheKey)
  const now = Date.now()
  const windowOpen = typeof existingData?.resetAt === 'number' && existingData.resetAt > now
  if (windowOpen && existingData.count > limit)
    return { limited: true, resetAt: existingData.resetAt }

  const resetAt = windowOpen ? existingData.resetAt! : buildCaptchaFallbackResetAt(now)
  const previousCount = windowOpen ? existingData.count : 0
  const newCount = previousCount + 1
  await cacheHelper.putJson(cacheKey, { count: newCount, resetAt }, getRateLimitWindowSeconds(resetAt, now))
  return { limited: newCount > limit, resetAt }
}

/**
 * Console Turnstile fallback is only for email proof flows when the widget cannot load.
 * Stricter than generic failed-auth limits because it skips client Turnstile.
 */
export async function isCaptchaFallbackIpRateLimited(c: Context): Promise<RateLimitStatus> {
  const ip = getClientIP(c)
  if (ip === 'unknown')
    return { limited: false }
  return await readCaptchaFallbackLimit(c, CAPTCHA_FALLBACK_IP_PATH, { ip }, DEFAULT_CAPTCHA_FALLBACK_IP_LIMIT)
}

export async function isCaptchaFallbackEmailRateLimited(c: Context, email: string): Promise<RateLimitStatus> {
  const accountKey = await getAccountRateLimitKey(email)
  if (!accountKey)
    return { limited: false }
  return await readCaptchaFallbackLimit(c, CAPTCHA_FALLBACK_EMAIL_PATH, { email: accountKey }, DEFAULT_CAPTCHA_FALLBACK_EMAIL_LIMIT)
}

export type CaptchaFallbackReserveResult = RateLimitStatus & {
  reason?: 'captcha_fallback_ip_rate_limit' | 'captcha_fallback_email_rate_limit'
}

/** Reserve one attempt: increment cache counters first, then compare to the limit (no separate read-then-write admission). */
export async function reserveCaptchaFallbackQuota(c: Context, email: string): Promise<CaptchaFallbackReserveResult> {
  const ip = getClientIP(c)
  if (ip !== 'unknown') {
    const ipStatus = await incrementCaptchaFallbackLimitAndCheck(
      c,
      CAPTCHA_FALLBACK_IP_PATH,
      { ip },
      DEFAULT_CAPTCHA_FALLBACK_IP_LIMIT,
    )
    if (ipStatus.limited)
      return { ...ipStatus, reason: 'captcha_fallback_ip_rate_limit' }
  }
  const accountKey = await getAccountRateLimitKey(email)
  if (accountKey) {
    const emailStatus = await incrementCaptchaFallbackLimitAndCheck(
      c,
      CAPTCHA_FALLBACK_EMAIL_PATH,
      { email: accountKey },
      DEFAULT_CAPTCHA_FALLBACK_EMAIL_LIMIT,
    )
    if (emailStatus.limited)
      return { ...emailStatus, reason: 'captcha_fallback_email_rate_limit' }
  }
  return { limited: false }
}

