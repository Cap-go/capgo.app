import type { EmailPreferenceKey, EmailPreferences } from '../utils/org_email_notifications.ts'
import type { Json } from '../utils/supabase.types.ts'
import { z } from 'zod'
import { getBentoSubscriberEmailByUuid, isBentoConfigured, unsubscribeBento } from '../utils/bento.ts'
import { bentoVisitorIdRateLimitKey, isBentoVisitorId, normalizeBentoVisitorId } from '../utils/bento_visitor_id.ts'
import { CacheHelper } from '../utils/cache.ts'
import { verifyCaptchaToken } from '../utils/captcha.ts'
import { BRES, createHono, parseBody, simpleErrorWithStatus, simpleRateLimit, useCors } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { getClientIP } from '../utils/rate_limit.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { limit, where } from '../utils/reylo_clauses.ts'
import { usersRef } from '../utils/shared_queries/identity.generated.ts'
import { syncUserPreferenceTags } from '../utils/user_preferences.ts'
import { getEnv } from '../utils/utils.ts'
import { version } from '../utils/version.ts'
import { updateUserEmailPreferences } from './queries.generated.ts'

/** Preference keys users can manage from the public email footer form. */
export const PUBLIC_EMAIL_PREFERENCE_KEYS = [
  'usage_limit',
  'credit_usage',
  'onboarding',
  'builder_onboarding',
  'weekly_stats',
  'monthly_stats',
  'billing_period_stats',
  'deploy_stats_24h',
  'bundle_created',
  'bundle_deployed',
  'device_error',
  'channel_self_rejected',
  'bundle_incompatible',
  'bundle_incompatible_expected',
  'security_updates',
] as const satisfies readonly EmailPreferenceKey[]

type PublicEmailPreferenceKey = typeof PUBLIC_EMAIL_PREFERENCE_KEYS[number]

const preferenceValueSchema = z.record(z.string(), z.boolean())

export const visitorUuidSchema = z.string().trim().refine(
  value => isBentoVisitorId(value),
  { message: 'invalid visitor id' },
).transform(value => normalizeBentoVisitorId(value)!)

const bodySchema = z.object({
  email: z.string().trim().pipe(z.email().max(320)).optional(),
  uuid: visitorUuidSchema.optional(),
  preferences: preferenceValueSchema.optional(),
  enable_notifications: z.boolean().optional(),
  opt_for_newsletters: z.boolean().optional(),
  unsubscribe_all: z.boolean().optional(),
  captcha_token: z.string().min(1).optional(),
}).refine(data => Boolean(data.email) || Boolean(data.uuid))

const uuidQuerySchema = z.object({
  uuid: visitorUuidSchema,
})

const RATE_LIMIT_PATH = '/rate-limit/email-preferences'
const RATE_LIMIT_EMAIL_PATH = '/rate-limit/email-preferences-email'
const RATE_LIMIT_TTL_SECONDS = 60 * 15
const RATE_LIMIT_MAX_PER_IP = 20
const RATE_LIMIT_MAX_PER_EMAIL = 10

export const app = createHono('', version)

app.use('/', useCors)

function normalizeEmail(email: string) {
  return email.trim().toLowerCase()
}

/** Escape `%` / `_` so PostgREST `ilike` cannot be used as a wildcard probe. */
interface PreferenceUserRow {
  id: string
  email: string
  enable_notifications: boolean
  opt_for_newsletters: boolean
  email_preferences: Json | null
}

export function escapeIlikeExact(value: string) {
  return value.replace(/\\/g, String.raw`\\`).replace(/%/g, String.raw`\%`).replace(/_/g, String.raw`\_`)
}

/** Accept `uuid`, `bento_uuid`, `id`, or a visitor id mistakenly sent as legacy `email` query param. */
export function resolveVisitorUuidFromRequestQuery(getQuery: (key: string) => string | undefined): string | null {
  for (const key of ['uuid', 'bento_uuid', 'id', 'email'] as const) {
    const value = getQuery(key)?.trim() ?? ''
    const normalized = normalizeBentoVisitorId(value)
    if (normalized)
      return normalized
  }
  return null
}

/** Bento footers sometimes still use `email={{ visitor.uuid }}` or append `bento_uuid`; treat those as uuid, not an address. */
export function normalizeEmailPreferencesBody(raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw }
  if (typeof out.email === 'string' && out.email.trim() === '')
    delete out.email
  if (typeof out.uuid === 'string' && out.uuid.trim() === '')
    delete out.uuid

  let resolvedUuid: string | null = null
  for (const key of ['uuid', 'bento_uuid', 'id', 'email'] as const) {
    const value = typeof out[key] === 'string' ? out[key].trim() : ''
    const normalized = value ? normalizeBentoVisitorId(value) : null
    if (normalized) {
      resolvedUuid = normalized
      break
    }
  }
  if (resolvedUuid)
    out.uuid = resolvedUuid

  const email = typeof out.email === 'string' ? out.email.trim() : ''
  if (email && normalizeBentoVisitorId(email))
    delete out.email
  return out
}

/**
 * Public footer form is opt-out only: keep allowlisted keys set to `false`.
 * Never re-enable preferences from this unauthenticated path.
 */
export function sanitizeOptOutPreferences(input: Record<string, boolean> | undefined): Partial<EmailPreferences> {
  if (!input)
    return {}
  const allowed = new Set<string>(PUBLIC_EMAIL_PREFERENCE_KEYS)
  const out: Partial<EmailPreferences> = {}
  for (const [key, value] of Object.entries(input)) {
    if (!allowed.has(key) || value !== false)
      continue
    out[key as PublicEmailPreferenceKey] = false
  }
  return out
}

function allPreferencesDisabled(): EmailPreferences {
  const prefs: EmailPreferences = {}
  for (const key of PUBLIC_EMAIL_PREFERENCE_KEYS)
    prefs[key] = false
  prefs.cli_realtime_feed = false
  prefs.daily_fail_ratio = false
  prefs.app_too_large = false
  return prefs
}

async function hashRateLimitKey(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

interface EmailPreferencesRateLimitData {
  count: number
  resetAt?: number
}

async function bumpRateLimit(
  c: Parameters<typeof getClientIP>[0],
  path: string,
  keyParams: Record<string, string>,
  max: number,
) {
  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(path, keyParams)
  const existing = await cacheHelper.matchJson<EmailPreferencesRateLimitData>(cacheKey)
  const now = Date.now()
  const windowOpen = typeof existing?.resetAt === 'number' && existing.resetAt > now

  // Fixed window: once the limit is reached for this window, reject without rewriting or extending TTL.
  if (windowOpen && existing.count >= max)
    return true

  const resetAt = windowOpen ? existing.resetAt! : now + RATE_LIMIT_TTL_SECONDS * 1000
  const count = (windowOpen ? existing.count : 0) + 1
  const ttlSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000))
  await cacheHelper.putJson(cacheKey, { count, resetAt } satisfies EmailPreferencesRateLimitData, ttlSeconds)
  return false
}

async function isEmailPreferencesIpRateLimited(
  c: Parameters<typeof getClientIP>[0],
): Promise<boolean> {
  const ip = getClientIP(c)
  if (ip === 'unknown')
    return false
  return await bumpRateLimit(c, RATE_LIMIT_PATH, { ip }, RATE_LIMIT_MAX_PER_IP)
}

async function isEmailPreferencesTargetRateLimited(
  c: Parameters<typeof getClientIP>[0],
  target: string,
): Promise<boolean> {
  const emailKey = await hashRateLimitKey(target)
  return await bumpRateLimit(c, RATE_LIMIT_EMAIL_PATH, { email: emailKey }, RATE_LIMIT_MAX_PER_EMAIL)
}

async function isEmailPreferencesRateLimited(
  c: Parameters<typeof getClientIP>[0],
  target: string,
): Promise<boolean> {
  if (await isEmailPreferencesIpRateLimited(c))
    return true
  return await isEmailPreferencesTargetRateLimited(c, target)
}

async function resolvePreferenceEmail(
  c: Parameters<typeof getClientIP>[0],
  email: string | undefined,
  uuid: string | undefined,
): Promise<string | null | undefined> {
  if (email)
    return normalizeEmail(email)
  if (!uuid)
    return null
  const resolved = await getBentoSubscriberEmailByUuid(c, uuid)
  if (resolved === undefined)
    return undefined
  return resolved ? normalizeEmail(resolved) : null
}

/**
 * Resolve a Bento visitor UUID to an email so the public form can prefill
 * without putting the address in the page URL.
 * Returns `{ status: 'ok', email }` on hit, `404` when lookup misses, or `503` when Bento lookup fails.
 */
app.get('/', async (c) => {
  if (c.req.raw.method === 'HEAD')
    return c.json(BRES)

  const visitorUuid = resolveVisitorUuidFromRequestQuery(key => c.req.query(key))
  const parsed = uuidQuerySchema.safeParse({ uuid: visitorUuid })
  if (!parsed.success) {
    return simpleErrorWithStatus(c, 400, 'invalid_payload', 'Invalid email preferences payload')
  }

  if (await isEmailPreferencesRateLimited(c, bentoVisitorIdRateLimitKey(parsed.data.uuid)))
    return simpleRateLimit({ reason: 'email_preferences_rate_limit' })

  const email = await getBentoSubscriberEmailByUuid(c, parsed.data.uuid)
  if (email === undefined)
    return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not resolve email preferences')
  if (email === null)
    return simpleErrorWithStatus(c, 404, 'email_preferences_not_found', 'Email preferences could not be found')
  return c.json({ ...BRES, email })
})

/**
 * Public email-footer preference save.
 * Always returns the same success payload whether or not the email belongs to a Capgo user.
 * Never loads or returns existing preferences (existence oracle safe).
 * Opt-out only: cannot re-enable prefs without an authenticated Capgo session.
 * Cloudflare Turnstile is required when CAPTCHA_SECRET_KEY is configured.
 * Accepts legacy `email` (already-sent links) or `uuid` (Bento visitor UUID).
 */
app.post('/', async (c) => {
  const raw = await parseBody<Record<string, unknown>>(c)
  const parsed = bodySchema.safeParse(normalizeEmailPreferencesBody(raw))
  if (!parsed.success) {
    // Validation errors are allowed — they do not reveal whether an account exists.
    return c.json({ error: 'invalid_payload', status: 'Error', message: 'Invalid email preferences payload' }, 400)
  }

  // Enforce per-IP throttling before Turnstile verification to shield captcha checks from IP floods.
  if (await isEmailPreferencesIpRateLimited(c))
    return simpleRateLimit({ reason: 'email_preferences_rate_limit' })

  const captchaSecret = getEnv(c, 'CAPTCHA_SECRET_KEY')
  if (captchaSecret.length > 0) {
    if (!parsed.data.captcha_token) {
      return c.json({ error: 'invalid_captcha', status: 'Error', message: 'Captcha token is required' }, 400)
    }
    await verifyCaptchaToken(c, parsed.data.captcha_token, captchaSecret)
  }

  // Enforce per-email/UUID throttling after captcha so unverified callers cannot lock out a victim's opt-out.
  const rateLimitKey = parsed.data.email ? normalizeEmail(parsed.data.email) : bentoVisitorIdRateLimitKey(parsed.data.uuid!)
  if (await isEmailPreferencesTargetRateLimited(c, rateLimitKey))
    return simpleRateLimit({ reason: 'email_preferences_rate_limit' })

  const unsubscribeAll = parsed.data.unsubscribe_all === true
  const preferenceOptOuts = sanitizeOptOutPreferences(parsed.data.preferences)
  const email = await resolvePreferenceEmail(c, parsed.data.email, parsed.data.uuid)
  if (email === undefined)
    return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not resolve email preferences')
  if (email === null) {
    if (parsed.data.uuid)
      return simpleErrorWithStatus(c, 404, 'email_preferences_not_found', 'Email preferences could not be found')
    return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not resolve email preferences')
  }

  const resolvedEmail = email

  let pg: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pg = await getPgClient(c)
    let user: PreferenceUserRow | null = null
    let error: unknown = null
    try {
      const rows = await usersRef.extend(
        where`${usersRef.$email} ILIKE ${escapeIlikeExact(resolvedEmail)}`,
        limit(2),
      ).run(pg)
      if (rows.length > 1)
        error = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }
      else
        user = rows[0] ? { id: rows[0].id, email: rows[0].email, enable_notifications: rows[0].enable_notifications, opt_for_newsletters: rows[0].opt_for_newsletters, email_preferences: rows[0].email_preferences as Json | null } : null
    }
    catch (lookupError) {
      error = lookupError
    }

    if (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'email_preferences lookup failed',
        error: serializeError(error),
      })
      return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not resolve email preferences')
    }

    if (user) {
      const previous = {
        ...user,
        email_preferences: (user.email_preferences ?? {}) as EmailPreferences,
      }
      const nextPrefs: EmailPreferences = unsubscribeAll
        ? allPreferencesDisabled()
        : {
            ...previous.email_preferences,
            ...preferenceOptOuts,
          }

      const update = {
        email_preferences: nextPrefs as Json,
        // Opt-out only for general flags too — never force them back on.
        enable_notifications: unsubscribeAll || parsed.data.enable_notifications === false
          ? false
          : previous.enable_notifications,
        opt_for_newsletters: unsubscribeAll || parsed.data.opt_for_newsletters === false
          ? false
          : previous.opt_for_newsletters,
      }

      let updated: PreferenceUserRow | null = null
      let updateError: unknown = null
      try {
        const updatedRow = await updateUserEmailPreferences.run(pg, {
          emailPreferences: update.email_preferences,
          enableNotifications: update.enable_notifications,
          optForNewsletters: update.opt_for_newsletters,
          userId: user.id,
        })
        updated = updatedRow ? { ...updatedRow, email_preferences: updatedRow.email_preferences as Json | null } : null
      }
      catch (error) {
        updateError = error
      }

      if (updateError) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'email_preferences update failed',
          error: serializeError(updateError),
        })
        return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not save email preferences')
      }
      if (!updated) {
        return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not save email preferences')
      }

      await syncUserPreferenceTags(c, resolvedEmail, updated, previous, resolvedEmail)
    }

    if (unsubscribeAll) {
      const unsubscribed = await unsubscribeBento(c, resolvedEmail)
      if (unsubscribed === false) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'email_preferences bento unsubscribe failed',
        })
        if (isBentoConfigured(c))
          return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not save email preferences')
      }
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'email_preferences_saved',
      unsubscribeAll,
      preferenceKeys: Object.keys(preferenceOptOuts),
    })
    return c.json(BRES)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'email_preferences unexpected error',
      error: serializeError(error),
    })
    return simpleErrorWithStatus(c, 503, 'email_preferences_unavailable', 'Could not save email preferences')
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
})
