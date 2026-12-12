import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import { z } from 'zod'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { gotrueAuth } from '../utils/gotrue_auth.ts'
import { createHono, parseBody, quickError, simpleError, simpleRateLimit, useCors } from '../utils/hono.ts'
import { getClaimsFromJWT, middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { clearFailedAccountAuth, isAccountRateLimited, recordFailedAccountAuth } from '../utils/rate_limit.ts'
import { buildRateLimitInfo } from '../utils/rateLimitInfo.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { withRlsContext } from '../utils/pg_rls.ts'
import { version } from '../utils/version.ts'

const bodySchema = z.object({
  token: z.string().optional(),
  token_hash: z.string().optional(),
  type: z.enum(['email', 'magiclink']).optional(),
})

export const app = createHono('', version)

app.use('/', useCors)

// Runs verify_email_otp_auth as the OTP session itself, so auth.jwt() carries that session's amr claims.
export async function verifyEmailOtpAuthSession(c: Context, accessToken: string): Promise<{ verified: boolean, error: { message: string } | null }> {
  const claims = await getClaimsFromJWT(c, `Bearer ${accessToken}`)
  if (!claims?.sub)
    return { verified: false, error: { message: 'Invalid JWT' } }
  try {
    const verified = await withRlsContext(c, { kind: 'jwt', userId: claims.sub, claims }, async (client) => {
      const { rows } = await client.query<ReyloRows['verifyEmailOtpAuthSession.verified']>('SELECT public.verify_email_otp_auth() AS verified')
      return rows[0]?.verified
    })
    return { verified: verified === true, error: null }
  }
  catch (error) {
    return { verified: false, error: error instanceof Error ? error : { message: String(error) } }
  }
}

app.post('/', middlewareAuth, async (c) => {
  const rawBody = await parseBody<{ token?: string, token_hash?: string, type?: 'email' | 'magiclink' }>(c)
  const token = rawBody.token?.replaceAll(' ', '') ?? ''
  const tokenHash = rawBody.token_hash?.trim() ?? ''

  const validationPayload: { token: string, token_hash: string, type?: 'email' | 'magiclink' } = {
    token,
    token_hash: tokenHash,
  }
  if (rawBody.type !== undefined) {
    validationPayload.type = rawBody.type
  }

  const validation = safeParseSchema(bodySchema, validationPayload)
  if (!validation.success) {
    throw simpleError('invalid_body', 'Invalid request body', { errors: validation.error.message })
  }
  const otpType = validation.data.type ?? 'email'
  if (!token && !tokenHash) {
    throw simpleError('invalid_body', 'Token or token_hash is required')
  }
  if (token && tokenHash) {
    throw simpleError('invalid_body', 'Provide token or token_hash, not both')
  }
  if (token && token.length !== 6) {
    throw simpleError('invalid_body', 'Token must be 6 characters long')
  }

  const auth = c.get('auth')
  if (!auth?.userId) {
    return quickError(401, 'not_authenticated', 'Not authenticated')
  }
  if (auth.authType !== 'jwt') {
    return quickError(401, 'invalid_auth_type', 'JWT authentication required')
  }

  const accountRateLimitStatus = await isAccountRateLimited(c, auth.userId)
  if (accountRateLimitStatus.limited) {
    return simpleRateLimit({ reason: 'too_many_failed_account_auth_attempts', ...buildRateLimitInfo(accountRateLimitStatus.resetAt) })
  }

  const authorization = c.get('authorization')
  if (!authorization) {
    return quickError(401, 'no_authorization', 'No authorization header provided')
  }

  const claims = await getClaimsFromJWT(c, authorization)
  const email = claims?.email
  if (!email && token) {
    return quickError(400, 'missing_email', 'Email is required to verify OTP')
  }

  const gotrue = gotrueAuth(c)
  let verifyData: Awaited<ReturnType<typeof gotrue.verifyOtp>>['data']
  let verifyError: Awaited<ReturnType<typeof gotrue.verifyOtp>>['error']
  if (tokenHash) {
    ({ data: verifyData, error: verifyError } = await gotrue.verifyOtp({
      token_hash: tokenHash,
      type: otpType,
    }))
  }
  else {
    if (!email) {
      return quickError(400, 'missing_email', 'Email is required to verify OTP')
    }
    ({ data: verifyData, error: verifyError } = await gotrue.verifyOtp({
      email,
      token,
      type: otpType,
    }))
  }

  if (verifyError || !verifyData?.session?.access_token) {
    await recordFailedAccountAuth(c, auth.userId)
    cloudlog({ requestId: c.get('requestId'), context: 'verify_email_otp - verifyOtp failed', error: verifyError?.message })
    return quickError(401, 'invalid_otp', 'Invalid or expired OTP')
  }

  if (verifyData.user?.id && verifyData.user.id !== auth.userId) {
    await recordFailedAccountAuth(c, auth.userId)
    return quickError(403, 'otp_user_mismatch', 'OTP does not match current user')
  }
  if (!verifyData.user?.id) {
    await recordFailedAccountAuth(c, auth.userId)
    return quickError(500, 'no_user', 'No user associated with OTP')
  }

  const emailOtpAuth = await verifyEmailOtpAuthSession(c, verifyData.session.access_token)
  if (emailOtpAuth.error) {
    cloudlog({
      requestId: c.get('requestId'),
      context: 'verify_email_otp - OTP session auth method check errored',
      error: emailOtpAuth.error.message,
    })
    return quickError(500, 'otp_auth_check_failed', 'OTP session verification check failed')
  }

  if (!emailOtpAuth.verified) {
    await recordFailedAccountAuth(c, auth.userId)
    cloudlog({
      requestId: c.get('requestId'),
      context: 'verify_email_otp - OTP session auth method check failed',
    })
    return quickError(401, 'invalid_otp_auth', 'OTP session verification failed')
  }

  await clearFailedAccountAuth(c, auth.userId)

  const otpVerifiedAt = new Date().toISOString()
  let recordError: { message?: string } | null = null
  const verifiedUserId = verifyData.user.id
  const pg = await getPgClient(c)
  try {
    // In a transaction: Hyperdrive can answer a bare SELECT of a writing function
    // from its query cache without running it.
    await withPgTransaction(pg, tx => tx.query<ReyloRows['private_verify_email_otp']>('SELECT public.record_email_otp_verified(p_user_id => $1)', [verifiedUserId]))
  }
  catch (error) {
    recordError = error instanceof Error ? error : { message: String(error) }
  }
  finally {
    closeClient(c, pg)
  }

  if (recordError) {
    cloudlog({ requestId: c.get('requestId'), context: 'verify_email_otp - record failed', error: recordError?.message })
    return quickError(500, 'record_failed', 'Failed to record OTP verification')
  }

  return c.json({ verified_at: otpVerifiedAt })
})
