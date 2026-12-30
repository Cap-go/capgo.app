import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { CacheHelper } from '../../utils/cache.ts'
import { createHono, parseBody, quickError, simpleError, useCors } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { isTransientDatabaseError } from '../../utils/pg_errors.ts'
import { getClientIP } from '../../utils/rate_limit.ts'
import { safeParseSchema } from '../../utils/schema_validation.ts'
import { version } from '../../utils/version.ts'
import { checkDomainSso } from '../auth_queries.generated.ts'
import { querySsoEnforcementByDomain, querySsoRpcWithRetry } from './domain-enforcement.ts'

// Rate limiting: 60 requests per minute per IP (high enough for shared corporate NATs
// running debounced login checks while still curbing domain enumeration).
const RATE_LIMIT_WINDOW_SECONDS = 60
const RATE_LIMIT_MAX_REQUESTS = 60
const RATE_LIMIT_CACHE_PATH = '/.sso-check-domain-rate'

interface RateLimitCounter {
  count: number
  resetAt: number
}

async function checkDomainRateLimit(c: Context): Promise<boolean> {
  const ip = getClientIP(c)

  const cacheHelper = new CacheHelper(c)
  const cacheKey = cacheHelper.buildRequest(RATE_LIMIT_CACHE_PATH, { ip })
  const existing = await cacheHelper.matchJson<RateLimitCounter>(cacheKey)

  const now = Date.now()
  const inWindow = Boolean(existing && existing.resetAt > now)
  // Fixed window: once over the limit, reject without rewriting the cache entry.
  if (inWindow && existing!.count >= RATE_LIMIT_MAX_REQUESTS) {
    cloudlog({ requestId: c.get('requestId'), message: 'check-domain rate limited', ip, count: existing!.count })
    return true
  }

  const count = inWindow ? existing!.count + 1 : 1
  const resetAt = inWindow ? existing!.resetAt : now + RATE_LIMIT_WINDOW_SECONDS * 1000

  await cacheHelper.putJson(cacheKey, { count, resetAt } satisfies RateLimitCounter, Math.max(1, Math.ceil((resetAt - now) / 1000)))

  return false
}

// supabase-js style result, so both lookups can run concurrently and report their own error.
async function callDomainSsoAsAnon(c: Context, domain: string): Promise<{ data: checkDomainSso.Row[] | null, error: Error | null }> {
  return querySsoRpcWithRetry(c, { kind: 'anon' }, client => checkDomainSso.run(client, { domain }), 'check_domain')
}

function selectPrimaryQueryError(enforcementError: Error | null, legacyError: Error | null): Error | null {
  if (enforcementError && !isTransientDatabaseError(enforcementError))
    return enforcementError
  if (legacyError && !isTransientDatabaseError(legacyError))
    return legacyError
  return enforcementError ?? legacyError
}

const bodySchema = z.object({
  email: z.email(),
})

export const app = createHono('', version)

app.use('/', useCors)

app.post('/', async (c) => {
  const rateLimited = await checkDomainRateLimit(c)
  if (rateLimited) {
    return quickError(429, 'rate_limited', 'Too many requests, please try again later')
  }

  const rawBody = await parseBody<{ email?: string }>(c)

  const validation = safeParseSchema(bodySchema, { email: rawBody.email })
  if (!validation.success) {
    throw simpleError('invalid_body', 'Invalid request body', { errors: validation.error.message })
  }

  const { email } = validation.data

  // Extract domain from email
  const domain = email.split('@')[1]?.toLowerCase().trim()
  if (!domain) {
    return quickError(400, 'invalid_email', 'Email must contain a domain')
  }

  const requestId = c.get('requestId')

  try {
    const [
      { data: enforcementData, error: enforcementError },
      { data: legacyData, error: legacyError },
    ] = await Promise.all([
      querySsoEnforcementByDomain(c, domain),
      callDomainSsoAsAnon(c, domain),
    ])

    if (enforcementError || legacyError) {
      cloudlogErr({
        requestId,
        context: 'check_domain - query error',
        domain,
        enforcementError: enforcementError?.message,
        legacyError: legacyError?.message,
      })
      const queryCause = selectPrimaryQueryError(enforcementError, legacyError)
      return quickError(500, 'query_error', 'Failed to check domain', {}, queryCause)
    }

    const enforcementRow = enforcementData?.[0]
    const legacyRow = legacyData?.[0]

    if (!enforcementRow && !legacyRow) {
      cloudlog({ requestId, context: 'check_domain - no SSO provider found', domain })
      return c.json({ has_sso: false })
    }

    cloudlog({
      requestId,
      context: 'check_domain - SSO provider found',
      domain,
      enforce_sso: enforcementRow?.enforce_sso,
      provider_id: legacyRow?.provider_id,
      org_id: enforcementRow?.org_id ?? legacyRow?.org_id,
    })

    return c.json({
      has_sso: true,
      enforce_sso: enforcementRow?.enforce_sso === true,
    })
  }
  catch (err) {
    if (err instanceof HTTPException)
      throw err
    cloudlogErr({ requestId, context: 'check_domain - unexpected error', error: String(err), domain })
    return quickError(500, 'internal_error', 'Internal server error', {}, err)
  }
})
