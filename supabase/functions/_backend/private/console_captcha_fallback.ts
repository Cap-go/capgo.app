import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { parseBody, quickError, simpleRateLimit, useCors } from '../utils/hono.ts'
import { buildRateLimitInfo } from '../utils/rateLimitInfo.ts'
import { cloudlog } from '../utils/logging.ts'
import {
  getClientIP,
  normalizeRateLimitAccountIdentifier,
  reserveCaptchaFallbackQuota,
} from '../utils/rate_limit.ts'
import { collectConsoleWebOrigins } from '../utils/console_web_origins.ts'
import { getEnv } from '../utils/utils.ts'
import { isEmailDomainSsoEnforced } from './sso/domain-enforcement.ts'

const BRES = { status: 'ok' as const }

const CAPTCHA_FALLBACK_UNKNOWN_USER_ERROR_CODES = new Set([
  'user_not_found',
  'signup_disabled',
  'otp_disabled',
])

interface GoTrueBinding {
  fetch: typeof fetch
}

export function isCaptchaFallbackUnknownUserUpstream(status: number, errorCode: string | undefined): boolean {
  if (errorCode && CAPTCHA_FALLBACK_UNKNOWN_USER_ERROR_CODES.has(errorCode))
    return true
  return false
}

async function readUpstreamAuthErrorCode(response: Response): Promise<string | undefined> {
  const header = response.headers.get('x-sb-error-code')
  if (header)
    return header
  try {
    const body = await response.clone().json() as { error_code?: string }
    return typeof body.error_code === 'string' ? body.error_code : undefined
  }
  catch {
    return undefined
  }
}

const bodySchema = z.object({
  email: z.string().email().max(320),
  purpose: z.enum(['magic_link', 'recover', 'resend_signup']),
  redirect_to: z.string().url().max(2048).optional(),
})

function trimTrailingSlashes(value: string) {
  let end = value.length
  while (end > 0 && value[end - 1] === '/')
    end--
  return value.slice(0, end)
}

function collectCaptchaFallbackAllowedOrigins(c: Context<MiddlewareKeyVariables>): Set<string> {
  const allowed = collectConsoleWebOrigins(c)
  for (const extra of getEnv(c, 'CAPTCHA_FALLBACK_ALLOWED_ORIGINS').split(',')) {
    const trimmed = extra.trim()
    if (!trimmed)
      continue
    try {
      allowed.add(new URL(trimmed).origin)
    }
    catch {
      // ignore invalid configured origin
    }
  }
  return allowed
}

function consoleOriginAllowed(c: Context<MiddlewareKeyVariables>, origin: string | undefined): boolean {
  if (!origin)
    return false
  try {
    const requestOrigin = new URL(origin).origin
    const allowed = collectCaptchaFallbackAllowedOrigins(c)
    if (allowed.size === 0)
      return false
    return allowed.has(requestOrigin)
  }
  catch {
    return false
  }
}

function resolveRecoverRedirectTo(
  c: Context<MiddlewareKeyVariables>,
  redirectTo: string | undefined,
  consoleRequestOrigin: string | undefined,
): string | undefined {
  const allowedOrigins = collectCaptchaFallbackAllowedOrigins(c)
  if (allowedOrigins.size === 0)
    return undefined

  let defaultBase = getEnv(c, 'WEBAPP_URL').trim()
  if (consoleRequestOrigin) {
    try {
      const requestOrigin = new URL(consoleRequestOrigin).origin
      if (allowedOrigins.has(requestOrigin))
        defaultBase = requestOrigin
    }
    catch {
      // ignore invalid Origin header
    }
  }
  if (!defaultBase)
    return undefined

  const defaultRedirect = `${trimTrailingSlashes(defaultBase)}/forgot_password?step=2`
  if (!redirectTo)
    return defaultRedirect

  try {
    const candidate = new URL(redirectTo)
    if (!allowedOrigins.has(candidate.origin))
      return defaultRedirect
    return candidate.href
  }
  catch {
    return defaultRedirect
  }
}

function resolveMagicLinkRedirectTo(
  c: Context<MiddlewareKeyVariables>,
  redirectTo: string | undefined,
): string | undefined {
  if (!redirectTo)
    return undefined
  const allowedOrigins = collectCaptchaFallbackAllowedOrigins(c)
  if (allowedOrigins.size === 0)
    return undefined
  try {
    const candidate = new URL(redirectTo)
    if (!allowedOrigins.has(candidate.origin))
      return undefined
    return candidate.href
  }
  catch {
    return undefined
  }
}

function captchaFallbackRelayAuth(
  c: Context<MiddlewareKeyVariables>,
  secretKey: string,
  goTrue: GoTrueBinding | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    'content-type': 'application/json',
    'user-agent': 'capgo-console-captcha-fallback',
  }
  if (goTrue) {
    const cfClientIp = c.req.header('cf-connecting-ip')
    if (cfClientIp)
      headers['x-forwarded-for'] = cfClientIp
    return headers
  }

  const cfClientIp = c.req.header('cf-connecting-ip') ?? getClientIP(c)
  if (cfClientIp !== 'unknown') {
    headers['x-forwarded-for'] = cfClientIp
    headers['sb-forwarded-for'] = cfClientIp
  }
  return headers
}

async function relayCaptchaFallbackAuth(
  c: Context<MiddlewareKeyVariables>,
  purpose: z.infer<typeof bodySchema>['purpose'],
  email: string,
  redirectTo?: string,
) {
  const secretKey = getEnv(c, 'SUPABASE_SERVICE_ROLE_KEY')
  if (!secretKey.startsWith('sb_secret_'))
    throw new Error('captcha_fallback_requires_secret_key')

  const goTrue = (c.env as { GOTRUE?: GoTrueBinding } | undefined)?.GOTRUE
  const relayFetch = goTrue ? goTrue.fetch.bind(goTrue) : fetch
  const headers = captchaFallbackRelayAuth(c, secretKey, goTrue)
  const base = goTrue ? 'https://gotrue' : `${trimTrailingSlashes(getEnv(c, 'SUPABASE_URL'))}/auth/v1`
  if (purpose === 'magic_link') {
    const upstream = new URL(`${base}/otp`)
    const safeRedirect = resolveMagicLinkRedirectTo(c, redirectTo)
    if (safeRedirect)
      upstream.searchParams.set('redirect_to', safeRedirect)
    return await relayFetch(upstream, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, create_user: false, data: {} }),
    })
  }
  if (purpose === 'recover') {
    const upstream = new URL(`${base}/recover`)
    const safeRedirect = resolveRecoverRedirectTo(c, redirectTo, c.req.header('origin'))
    if (safeRedirect)
      upstream.searchParams.set('redirect_to', safeRedirect)
    return await relayFetch(upstream, {
      method: 'POST',
      headers,
      body: JSON.stringify({ email }),
    })
  }
  return await relayFetch(`${base}/resend`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, type: 'signup' }),
  })
}

export const app = new Hono<MiddlewareKeyVariables>()
app.use('*', useCors)

app.post('/', async (c) => {
  const captchaSecret = getEnv(c, 'CAPTCHA_SECRET_KEY') || getEnv(c, 'CLOUDFLARE_TURNSTILE_SECRET_KEY')
  if (!captchaSecret)
    return quickError(503, 'captcha_fallback_disabled', 'Captcha fallback is not enabled')

  if (!consoleOriginAllowed(c, c.req.header('origin')))
    return quickError(403, 'origin_not_allowed', 'Origin is not allowed')

  const parsed = bodySchema.safeParse(await parseBody(c))
  if (!parsed.success)
    return quickError(400, 'invalid_body', 'Invalid request body')

  const authEmail = parsed.data.email.trim()
  const quotaEmail = normalizeRateLimitAccountIdentifier(parsed.data.email)

  if (parsed.data.purpose === 'magic_link') {
    let ssoEnforced = false
    try {
      ssoEnforced = await isEmailDomainSsoEnforced(c, authEmail)
    }
    catch (error) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'captcha fallback SSO enforcement check failed',
        error,
      })
      return quickError(500, 'query_error', 'Failed to check domain')
    }
    if (ssoEnforced)
      return quickError(403, 'sso_enforced', 'SSO is required for this email domain')
  }

  const reserved = await reserveCaptchaFallbackQuota(c, quotaEmail)
  if (reserved.limited)
    return simpleRateLimit({ reason: reserved.reason ?? 'captcha_fallback_email_rate_limit', ...buildRateLimitInfo(reserved.resetAt) })

  let response: Response
  try {
    response = await relayCaptchaFallbackAuth(c, parsed.data.purpose, authEmail, parsed.data.redirect_to)
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'captcha fallback auth relay error',
      purpose: parsed.data.purpose,
      error,
    })
    return quickError(502, 'captcha_fallback_failed', 'Unable to send email')
  }

  const upstreamErrorCode = response.ok ? undefined : await readUpstreamAuthErrorCode(response)
  const relayTarget = (c.env as { GOTRUE?: GoTrueBinding } | undefined)?.GOTRUE ? 'gotrue' : 'hosted'
  cloudlog({
    requestId: c.get('requestId'),
    message: 'captcha fallback relay outcome',
    purpose: parsed.data.purpose,
    relayTarget,
    upstreamStatus: response.status,
    upstreamErrorCode: upstreamErrorCode ?? null,
  })

  if (response.ok)
    return c.json(BRES)

  if (response.status === 429)
    return simpleRateLimit({ reason: 'captcha_fallback_upstream_rate_limit', ...buildRateLimitInfo(Date.now() + 3_600_000) })
  if (response.status === 401 || response.status === 403)
    return quickError(503, 'captcha_fallback_failed', 'Unable to send email')
  if (response.status >= 500)
    return quickError(502, 'captcha_fallback_failed', 'Unable to send email')
  if (isCaptchaFallbackUnknownUserUpstream(response.status, upstreamErrorCode))
    return c.json(BRES)

  return quickError(502, 'captcha_fallback_failed', 'Unable to send email')
})
