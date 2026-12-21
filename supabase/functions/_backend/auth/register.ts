import type { Context } from 'hono'
import type { GotrueUser } from '../utils/gotrue_admin.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { normalizeOpenAIClickReference } from '../../shared/openai-click-reference.ts'
import { checkRegistrationEmail, deleteUserProfile, getCaptchaSecret, isAuthRateLimitError, isCaptchaFailedError, isLeakedPasswordError, isWeakPasswordError, LEAKED_PASSWORD_MESSAGE, provisionUserProfile } from '../utils/accountProvisioning.ts'
import { trackDatafastSignup } from '../utils/datafast.ts'
import { isDirectOfferMetadata, persistDirectOffer } from '../utils/direct_offer.ts'
import { gotrueAdmin } from '../utils/gotrue_admin.ts'
import { gotrueAuth } from '../utils/gotrue_auth.ts'
import { parseBody, simpleErrorWithStatus, useCors } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { getPasswordPolicyValidationErrors } from '../utils/password_policy.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'

const DEFAULT_PASSWORD_POLICY = {
  min_length: 6,
  require_uppercase: true,
  require_number: true,
  require_special: true,
}

const RANDOM_CHAR_LOWER = 'abcdefghijklmnopqrstuvwxyz'
const RANDOM_CHAR_UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const RANDOM_CHAR_DIGITS = '0123456789'
const RANDOM_CHAR_SYMBOLS = '!@#$%^&*-_=+?'
const RANDOM_CHAR_ALL = RANDOM_CHAR_LOWER + RANDOM_CHAR_UPPER + RANDOM_CHAR_DIGITS + RANDOM_CHAR_SYMBOLS
const RANDOM_CHAR_LENGTH = 32

function randomCharFrom(alphabet: string): string {
  const limit = 256 - (256 % alphabet.length)
  const buf = new Uint8Array(1)
  while (true) {
    crypto.getRandomValues(buf)
    if (buf[0] < limit)
      return alphabet[buf[0] % alphabet.length]
  }
}

/**
 * Generates a high-entropy internal password for passwordless signups so the
 * auth provider creates an immediate session while the user signs in via email
 * magic links (or sets their own password later in Account Settings).
 */
export function generatePasswordlessInternalPassword(): string {
  const chars: string[] = [
    randomCharFrom(RANDOM_CHAR_LOWER),
    randomCharFrom(RANDOM_CHAR_UPPER),
    randomCharFrom(RANDOM_CHAR_DIGITS),
    randomCharFrom(RANDOM_CHAR_SYMBOLS),
  ]
  while (chars.length < RANDOM_CHAR_LENGTH) {
    chars.push(randomCharFrom(RANDOM_CHAR_ALL))
  }
  const rand = new Uint32Array(chars.length)
  crypto.getRandomValues(rand)
  for (let i = chars.length - 1; i > 0; i--) {
    const j = rand[i] % (i + 1)
    ;[chars[i], chars[j]] = [chars[j], chars[i]]
  }
  return chars.join('')
}

const registerSchema = z.object({
  email: z.string().trim().pipe(z.email().max(320)),
  password: z.string().optional(),
  passwordless: z.boolean().optional(),
  first_name: z.string().trim().min(1).optional(),
  last_name: z.string().trim().min(1).optional(),
  ref: z.string().trim().min(1).optional(),
  signup_source: z.string().trim().min(1).optional(),
  signup_plugin: z.string().trim().min(1).optional(),
  first_touch_type: z.string().trim().min(1).optional(),
  first_touch_path: z.string().trim().min(1).optional(),
  utm_source: z.string().trim().min(1).optional(),
  utm_medium: z.string().trim().min(1).optional(),
  utm_campaign: z.string().trim().min(1).optional(),
  utm_content: z.string().trim().min(1).max(256).optional().catch(undefined),
  utm_term: z.string().trim().min(1).max(256).optional().catch(undefined),
  // Optional attribution must never block an otherwise valid registration.
  oppref: z.unknown().transform(normalizeOpenAIClickReference).optional(),
  // Paid-ads signups send offer=trial_card (or legacy offer=direct): card required to start 14-day free trial. Any other value is ignored.
  offer: z.string().max(64).optional(),
  opt_for_newsletters: z.boolean().default(false),
  captcha_token: z.string().min(1).optional(),
  registration_device_type: z.string().trim().min(1).optional(),
  registration_os: z.string().trim().min(1).optional(),
  registration_browser: z.string().trim().min(1).optional(),
  // The website's `datafast_visitor_id` cookie, so the signup goal is recorded here instead of in the browser.
  datafast_visitor_id: z.string().trim().max(128).optional().catch(undefined),
})

const ACCOUNT_DELETED_MESSAGE = 'Account is in error, please contact support at support@capgo.app'
const EMAIL_EXISTS_MESSAGE = 'User already registered'

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

function isUserAlreadyRegisteredError(err: unknown): boolean {
  const anyErr = err as { code?: string, message?: string }
  const code = String(anyErr?.code ?? '').toLowerCase()
  const message = String(anyErr?.message ?? '').toLowerCase()
  if (code === 'user_already_exists' || code === 'email_exists' || code === 'email_address_already_registered') {
    return true
  }
  return message.includes('already registered') || message.includes('user already exists')
}

function isEmailConfirmationPending(user: Pick<GotrueUser, 'email_confirmed_at'> | null | undefined): boolean {
  return Boolean(user) && !user?.email_confirmed_at
}

async function rollbackCreatedUser(c: Context<MiddlewareKeyVariables>, userId: string) {
  const admin = gotrueAdmin(c)
  const requestId = c.get('requestId')

  const { error: profileDeleteError } = await deleteUserProfile(c, userId)
  if (profileDeleteError) {
    cloudlogErr({
      requestId,
      message: 'auth register rollback users delete failed',
      userId,
      error: serializeError(profileDeleteError),
    })
  }

  const { error: authDeleteError } = await admin.deleteUser(userId)
  if (authDeleteError) {
    cloudlogErr({
      requestId,
      message: 'auth register rollback auth delete failed',
      userId,
      error: serializeError(authDeleteError),
    })
  }
}

app.post('/', async (c) => {
  const rawBody = await parseBody<Record<string, unknown>>(c)
  const validationResult = safeParseSchema(registerSchema, rawBody)
  if (!validationResult.success) {
    return simpleErrorWithStatus(c, 400, 'invalid_request', 'Invalid registration request', {
      errors: validationResult.error.message,
    })
  }

  const body = validationResult.data
  const normalizedEmail = body.email.trim().toLowerCase()
  const captchaSecret = getCaptchaSecret(c)

  if (captchaSecret.length > 0 && !body.captcha_token) {
    return simpleErrorWithStatus(c, 422, 'captcha_failed', 'Captcha verification failed')
  }

  const isPasswordless = body.passwordless ?? (body.password === undefined)
  if (isPasswordless !== (body.password === undefined)) {
    return simpleErrorWithStatus(c, 400, 'invalid_request', 'Invalid registration request')
  }
  const effectivePassword = isPasswordless ? generatePasswordlessInternalPassword() : body.password!

  if (!isPasswordless) {
    const passwordPolicyErrors = getPasswordPolicyValidationErrors(effectivePassword, DEFAULT_PASSWORD_POLICY)
    if (passwordPolicyErrors.length > 0 || !/[a-z]/.test(effectivePassword)) {
      return simpleErrorWithStatus(c, 400, 'invalid_request', 'Invalid registration request', {
        errors: passwordPolicyErrors.length > 0
          ? passwordPolicyErrors
          : ['Password must contain at least one lowercase letter'],
      })
    }
  }

  const { data: notDeleted, error: deletedCheckError } = await checkRegistrationEmail(c, normalizedEmail)

  if (deletedCheckError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'auth register is_not_deleted check failed',
      error: serializeError(deletedCheckError),
    })
    return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
  }

  if (!notDeleted) {
    return simpleErrorWithStatus(c, 403, 'account_deleted', ACCOUNT_DELETED_MESSAGE)
  }

  const userMetadata: Record<string, string> = {}
  if (body.first_name)
    userMetadata.first_name = body.first_name
  if (body.last_name)
    userMetadata.last_name = body.last_name
  if (body.ref)
    userMetadata.ref = body.ref
  for (const key of ['signup_source', 'signup_plugin', 'first_touch_type', 'first_touch_path', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'oppref'] as const) {
    if (body[key])
      userMetadata[key] = body[key]
  }
  if (body.registration_device_type)
    userMetadata.registration_device_type = body.registration_device_type
  if (body.registration_os)
    userMetadata.registration_os = body.registration_os
  if (body.registration_browser)
    userMetadata.registration_browser = body.registration_browser
  if (isPasswordless)
    userMetadata.signup_auth_method = 'passwordless'

  const { data: signupData, error: signupError } = await gotrueAuth(c, { forwardClientIp: true }).signUp({
    email: normalizedEmail,
    password: effectivePassword,
    options: {
      ...(captchaSecret.length > 0 && body.captcha_token
        ? { captchaToken: body.captcha_token }
        : {}),
      data: userMetadata,
    },
  })

  if (signupError) {
    cloudlog({
      requestId: c.get('requestId'),
      context: 'auth register signUp failed',
      error: signupError.message,
      status: signupError.status,
      code: signupError.code,
    })
    if (isCaptchaFailedError(signupError)) {
      return simpleErrorWithStatus(c, 422, 'captcha_failed', 'Captcha verification failed')
    }
    if (isAuthRateLimitError(signupError)) {
      return simpleErrorWithStatus(c, 429, 'too_many_requests', 'Too many requests')
    }
    if (isUserAlreadyRegisteredError(signupError)) {
      return simpleErrorWithStatus(c, 409, 'email_exists', EMAIL_EXISTS_MESSAGE)
    }
    // A fixable input error: answering with a generic 500 left people retrying the same password.
    if (isWeakPasswordError(signupError)) {
      return simpleErrorWithStatus(c, 422, 'weak_password', isLeakedPasswordError(signupError) ? LEAKED_PASSWORD_MESSAGE : signupError.message)
    }
    return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
  }

  const userId = signupData.user?.id
  const accessToken = signupData.session?.access_token
  const refreshToken = signupData.session?.refresh_token

  if (!userId) {
    return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
  }

  if (!accessToken || !refreshToken) {
    if (isEmailConfirmationPending(signupData.user)) {
      cloudlog({
        requestId: c.get('requestId'),
        context: 'auth register awaiting email confirmation',
        userId,
      })
      return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
    }

    cloudlog({
      requestId: c.get('requestId'),
      context: 'auth register missing session after signUp',
      userId,
      hasAccessToken: Boolean(accessToken),
      hasRefreshToken: Boolean(refreshToken),
    })
    await rollbackCreatedUser(c, userId)
    return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
  }

  // Paid-ads signups require a card to start their 14-day free trial. Store the normalized offer in server-only
  // app metadata (users can edit user_metadata) before the profile insert creates
  // their first org, so the org trigger reads it.
  if (isDirectOfferMetadata({ offer: body.offer })) {
    try {
      await persistDirectOffer(gotrueAdmin(c), userId)
    }
    catch (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'auth register direct offer persist failed',
        error: serializeError(error),
      })
      await rollbackCreatedUser(c, userId)
      return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
    }
  }

  const { error: profileError } = await provisionUserProfile(c, {
    id: userId,
    email: normalizedEmail,
    first_name: body.first_name ?? '',
    last_name: body.last_name ?? '',
    opt_for_newsletters: body.opt_for_newsletters,
  })

  if (profileError) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'auth register users upsert failed',
      error: serializeError(profileError),
    })
    await rollbackCreatedUser(c, userId)
    return simpleErrorWithStatus(c, 500, 'registration_failed', 'Registration failed')
  }

  const datafastSignupTracked = await trackDatafastSignup(c, body.datafast_visitor_id, normalizedEmail)

  return c.json({
    user: { id: userId },
    session: {
      access_token: accessToken,
      refresh_token: refreshToken,
    },
    ...(isPasswordless ? { passwordless: true } : {}),
    // Tells the website not to send its own DataFast signup event as well.
    ...(datafastSignupTracked ? { datafast_signup_tracked: true } : {}),
  })
})
