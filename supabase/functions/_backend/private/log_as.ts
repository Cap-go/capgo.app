import type { Context } from 'hono'
import type { GotrueAdmin } from '../utils/gotrue_admin.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { gotrueAdmin } from '../utils/gotrue_admin.ts'
import { gotrueAuth } from '../utils/gotrue_auth.ts'
import { parseBody, simpleError, useCors } from '../utils/hono.ts'
import { getClaimsFromJWT, middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { checkIsPlatformAdmin } from '../utils/queries.generated.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import {
  findAuthUserEmailByEmail,
  findOrgOwnerSuperAdmin,
  upsertPlatformImpersonationSession,
} from './auth_queries.generated.ts'

export const bodySchema = z.object({
  user_id: z.string().optional(),
  email: z.string().optional(),
  org_id: z.string().optional(),
  identifier: z.string().optional(),
})

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+$/

export interface LogAsBody {
  user_id?: string
  email?: string
  org_id?: string
  identifier?: string
}

export type LogAsIdentifier
  = | { kind: 'user_id', value: string }
    | { kind: 'email', value: string }
    | { kind: 'org_id', value: string }
    | { kind: 'identifier', value: string }

function normalizeIdentifierValue(value: string | undefined): string | null {
  const normalized = value?.trim()
  return normalized || null
}

function assertUuid(value: string, field: string) {
  if (!UUID_REGEX.test(value))
    throw simpleError('invalid_identifier', `${field} must be a valid UUID`, { field })
}

function assertEmail(value: string) {
  if (!EMAIL_REGEX.test(value))
    throw simpleError('invalid_identifier', 'email must be a valid email address')
}

export function resolveLogAsIdentifier(body: LogAsBody): LogAsIdentifier {
  const identifiers: LogAsIdentifier[] = []

  const userId = normalizeIdentifierValue(body.user_id)
  if (userId) {
    assertUuid(userId, 'user_id')
    identifiers.push({ kind: 'user_id', value: userId })
  }

  const email = normalizeIdentifierValue(body.email)
  if (email) {
    assertEmail(email)
    identifiers.push({ kind: 'email', value: email.toLowerCase() })
  }

  const orgId = normalizeIdentifierValue(body.org_id)
  if (orgId) {
    assertUuid(orgId, 'org_id')
    identifiers.push({ kind: 'org_id', value: orgId })
  }

  const identifier = normalizeIdentifierValue(body.identifier)
  if (identifier) {
    if (!UUID_REGEX.test(identifier) && !EMAIL_REGEX.test(identifier))
      throw simpleError('invalid_identifier', 'identifier must be a user id, email, or organization id')
    identifiers.push(EMAIL_REGEX.test(identifier)
      ? { kind: 'email', value: identifier.toLowerCase() }
      : { kind: 'identifier', value: identifier })
  }

  if (identifiers.length !== 1) {
    throw simpleError('invalid_identifier', 'Provide exactly one of user_id, email, org_id, or identifier', {
      provided: identifiers.map(identifier => identifier.kind),
    })
  }

  return identifiers[0]
}

async function getUserEmailById(admin: GotrueAdmin, userId: string): Promise<{ email: string | null, error: unknown }> {
  const { data: userData, error: userError } = await admin.getUserById(userId)

  return {
    email: userData?.user?.email ?? null,
    error: userError,
  }
}

async function getUserEmailByAuthEmail(c: Context<MiddlewareKeyVariables>, email: string): Promise<string | null> {
  const pgClient = await getPgClient(c)

  try {
    const row = await findAuthUserEmailByEmail.run(pgClient, { email })

    return row?.email ?? null
  }
  catch (error) {
    throw simpleError('user_lookup_error', 'User lookup error', { email, error })
  }
  finally {
    await closeClient(c, pgClient)
  }
}

async function getOrgOwner(c: Context<MiddlewareKeyVariables>, orgId: string): Promise<{ userId: string, email: string } | null> {
  const pgClient = await getPgClient(c)

  try {
    const owner = await findOrgOwnerSuperAdmin.run(pgClient, { orgId })

    return owner ? { userId: owner.user_id, email: owner.email } : null
  }
  catch (error) {
    throw simpleError('org_lookup_error', 'Organization lookup error', { orgId, error })
  }
  finally {
    await closeClient(c, pgClient)
  }
}

async function getOrgOwnerEmail(c: Context<MiddlewareKeyVariables>, admin: GotrueAdmin, orgId: string): Promise<string> {
  const owner = await getOrgOwner(c, orgId)

  if (!owner)
    throw simpleError('org_does_not_exist', 'Organization does not exist', { orgId })

  const { email, error } = await getUserEmailById(admin, owner.userId)
  if (!email)
    throw simpleError('org_owner_does_not_exist', 'Organization owner does not exist', { orgId, ownerUserId: owner.userId, error })

  return email
}

async function resolveUserEmail(c: Context<MiddlewareKeyVariables>, admin: GotrueAdmin, identifier: LogAsIdentifier): Promise<string> {
  if (identifier.kind === 'email') {
    const email = await getUserEmailByAuthEmail(c, identifier.value)
    if (!email)
      throw simpleError('user_does_not_exist', 'User does not exist', { email: identifier.value })
    return email
  }

  if (identifier.kind === 'org_id')
    return getOrgOwnerEmail(c, admin, identifier.value)

  const { email, error } = await getUserEmailById(admin, identifier.value)
  if (email)
    return email

  if (identifier.kind === 'identifier' && UUID_REGEX.test(identifier.value))
    return getOrgOwnerEmail(c, admin, identifier.value)

  throw simpleError('user_does_not_exist', 'User does not exist', { userId: identifier.value, error })
}

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

app.post('/', middlewareAuth, async (c) => {
  const authToken = c.req.header('authorization')

  if (!authToken)
    throw simpleError('not_authorized', 'Not authorized')

  const body = await parseBody<any>(c)
  const parsedBodyResult = safeParseSchema(bodySchema, body)
  if (!parsedBodyResult.success) {
    throw simpleError('invalid_json_body', 'Invalid json body', { body, parsedBodyResult })
  }

  const admin = gotrueAdmin(c)

  // Canonical platform-admin check for impersonation.
  // This endpoint must only use is_platform_admin for user-facing platform-rights.
  let isAdmin: boolean | null = null
  try {
    isAdmin = await withRlsContext(c, authPrincipal(c), async (client) => {
      const { is_admin } = await checkIsPlatformAdmin.run(client)
      return is_admin ?? null
    })
  }
  catch (adminError) {
    throw simpleError('is_admin_error', 'Is admin error', { adminError })
  }

  if (!isAdmin)
    throw simpleError('not_admin', 'Not admin')

  const identifier = resolveLogAsIdentifier(parsedBodyResult.data)
  const userEmail = await resolveUserEmail(c, admin, identifier)

  const { data: magicLink, error: magicError } = await admin.generateLink({
    type: 'magiclink',
    email: userEmail,
  })

  if (magicError) {
    throw simpleError('generate_magic_link_error', 'Generate magic link error', { magicError })
  }

  const { data: authData, error: authError } = await gotrueAuth(c).verifyOtp({ token_hash: magicLink.properties.hashed_token, type: 'email' })

  if (authError) {
    throw simpleError('auth_error', 'Auth error', { authError })
  }

  const jwt = authData.session?.access_token
  const refreshToken = authData.session?.refresh_token

  if (!jwt) {
    throw simpleError('no_jwt', 'No jwt', { authData })
  }

  // Register this magic-link session so verify_mfa allows support spoof of
  // MFA-enforced customers (OTP alone must not satisfy MFA for normal users).
  const spoofClaims = await getClaimsFromJWT(c, jwt)
  const adminAuth = c.get('auth')
  const adminUserId = adminAuth?.userId
  const sessionId = spoofClaims?.session_id
  const targetUserId = spoofClaims?.sub
  if (!spoofClaims || !sessionId || !targetUserId || !adminUserId) {
    cloudlog({
      requestId: c.get('requestId'),
      context: 'log_as - missing claims for impersonation session registration',
      hasSpoofClaims: Boolean(spoofClaims),
      hasSessionId: Boolean(sessionId),
      hasTargetUserId: Boolean(targetUserId),
      hasAdminUserId: Boolean(adminUserId),
    })
    throw simpleError(
      'impersonation_session_error',
      'Failed to resolve claims for impersonation session',
      {
        hasSpoofClaims: Boolean(spoofClaims),
        hasSessionId: Boolean(sessionId),
        hasTargetUserId: Boolean(targetUserId),
        hasAdminUserId: Boolean(adminUserId),
      },
    )
  }

  const jwtExpMs = spoofClaims.exp
    ? spoofClaims.exp * 1000
    : Date.now() + 60 * 60 * 1000
  // Access tokens are ~1h; refresh keeps the same session_id. Keep the registry
  // row long enough that support spoof does not lose MFA mid-session.
  const IMPERSONATION_SESSION_TTL_MS = 24 * 60 * 60 * 1000
  const expiresAt = new Date(Math.max(jwtExpMs, Date.now() + IMPERSONATION_SESSION_TTL_MS))
  const pgClient = await getPgClient(c)
  try {
    await upsertPlatformImpersonationSession.run(pgClient, {
      sessionId,
      targetUserId,
      adminUserId,
      expiresAt: expiresAt.toISOString(),
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      context: 'log_as - failed to register impersonation session',
      error: error instanceof Error ? error.message : String(error),
      sessionId,
      targetUserId,
      adminUserId,
    })
    throw simpleError('impersonation_session_error', 'Failed to register impersonation session', { error })
  }
  finally {
    await closeClient(c, pgClient)
  }

  return c.json({ jwt, refreshToken })
})
