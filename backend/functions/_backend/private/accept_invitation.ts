import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { isLeakedPasswordError, isWeakPasswordError, LEAKED_PASSWORD_MESSAGE } from '../utils/accountProvisioning.ts'
import { gotrueAdmin } from '../utils/gotrue_admin.ts'
import { gotrueAuth } from '../utils/gotrue_auth.ts'
import { parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { cloudlog, serializeError } from '../utils/logging.ts'
import { captureOrganizationInvitationPosthogEvent, sanitizeOrganizationInvitationFailureReason } from '../utils/organization_invitation_posthog.ts'
import { getEffectivePasswordMinLength, getPasswordPolicyValidationErrors } from '../utils/password_policy.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { lockRbacOrg, lockRbacOrgsPair } from '../utils/shared_queries/ops.generated.ts'
import { getRequestCountry } from '../utils/request_country.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { findUserByEmail, userById } from '../utils/shared_queries/lookups.ts'
import { syncUserPreferenceTags } from '../utils/user_preferences.ts'
import { getEnv } from '../utils/utils.ts'
import {
  acceptTmpUserInvitation,
  checkInvitedUserAdopted,
  checkInvitedUserRollbackLease,
  claimInvitedUserId,
  clearInvitedUserRollback,
  deleteOrgUsersForUser,
  deleteRoleBindingsForUser,
  deleteUserById,
  findTmpUserByMagicString,
  insertInvitedUser,
  insertInvitedUserLegacy,
  lockInvitedUserForRollback,
  lockInvitedUserRollback,
  lockPendingInvitation,
  markInvitedUserRollbackPending,
} from './auth_queries.generated.ts'
import { orgById } from './identity_queries.ts'

interface AcceptInvitation {
  password: string
  magic_invite_string: string
  opt_for_newsletters: boolean
  captchaToken?: string
}

interface PasswordPolicy {
  enabled: boolean
  min_length: number
  require_uppercase: boolean
  require_number: boolean
  require_special: boolean
}

// Default password policy (when org has no policy set)
const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  enabled: true,
  min_length: 6,
  require_uppercase: true,
  require_number: true,
  require_special: true,
}

// Base schema for initial validation (without password)
const baseInvitationSchema = z.object({
  password: z.string(),
  magic_invite_string: z.string().min(1),
  opt_for_newsletters: z.boolean(),
  captchaToken: z.string().min(1).optional(),
})

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

function isUserAlreadyExistsAuthError(err: unknown): boolean {
  const anyErr = err as any
  const msg = String(anyErr?.message ?? '').toLowerCase()
  const code = String(anyErr?.code ?? '').toLowerCase()
  // Supabase/GoTrue can vary message and code depending on version/config.
  return (
    (code.includes('user') && code.includes('exists'))
    || (code.includes('email') && code.includes('exists'))
    || (msg.includes('already') && (msg.includes('registered') || msg.includes('exists') || msg.includes('user')))
  )
}

function isMissingCreatedViaInviteColumnError(err: unknown): boolean {
  const anyErr = err as any
  const code = String(anyErr?.code ?? '').toUpperCase()
  const msg = String(anyErr?.message ?? '').toLowerCase()

  // PostgREST returns schema cache errors as PGRST204.
  // Some environments may surface a Postgres undefined_column code (42703).
  return code === 'PGRST204' || code === '42703' || msg.includes('created_via_invite')
}

type UserRow = insertInvitedUser.Row
type InvitationRow = findTmpUserByMagicString.Row

async function lockRbacOrgsForInvitation(pg: PgClient, orgIds: string[]) {
  const sortedOrgIds = [...new Set(orgIds.filter(Boolean))].sort((left, right) => left.localeCompare(right))
  for (let index = 0; index < sortedOrgIds.length; index += 2) {
    const firstOrgId = sortedOrgIds[index]!
    const secondOrgId = sortedOrgIds[index + 1]
    if (secondOrgId)
      await lockRbacOrgsPair.run(pg, { firstOrgId, secondOrgId })
    else
      await lockRbacOrg.run(pg, { orgId: firstOrgId })
  }
}

function logRollbackError(c: Context, step: string, userId: string, error: unknown) {
  cloudlog({
    requestId: c.get('requestId'),
    message: `accept_invitation rollback: ${step} failed`,
    userId,
    error: serializeError(error),
  })
}

async function deleteAuthUserAndClearRollbackTombstone(c: Context, pg: PgClient, userId: string, leaseToken: string) {
  // ACTIVE also means public.users is still gone. If a dashboard login recreated it, the
  // check answers ADOPTED and drops the tombstone, so the account is kept.
  let leaseActive = false
  try {
    const { check_invited_user_rollback_lease: leaseStatus } = await withPgTransaction(
      pg,
      tx => checkInvitedUserRollbackLease.run(tx, { leaseToken, userId }),
    )
    leaseActive = leaseStatus === 'ACTIVE'
  }
  catch (error) {
    logRollbackError(c, 'lease check', userId, error)
  }
  if (!leaseActive)
    return

  // GoTrue deletes outside our transaction, so the lease can expire before this call runs.
  // A late deletion cannot hit the account of a later magic link attempt, because
  // claimInvitedUserId never gives out the same user ID twice. A dashboard login that
  // commits between the check above and this call is not covered.
  let deletedInGoTrue = false
  try {
    const result = await gotrueAdmin(c).deleteUser(userId)
    deletedInGoTrue = !result?.error || result.error.status === 404
    if (!deletedInGoTrue)
      logRollbackError(c, 'GoTrue deleteUser', userId, result.error)
  }
  catch (error) {
    logRollbackError(c, 'GoTrue deleteUser', userId, error)
  }
  if (!deletedInGoTrue)
    return
  try {
    await withPgTransaction(pg, tx => clearInvitedUserRollback.run(tx, { leaseToken, userId }))
  }
  catch (error) {
    logRollbackError(c, 'tombstone clear', userId, error)
  }
}

async function rollbackCreatedUser(c: Context, pg: PgClient, userId: string, invitation: InvitationRow) {
  // Best-effort rollback so users can retry the invite flow if something fails mid-way.
  // This request only owns the account while the invitation is still pending. The row is
  // locked like accept_tmp_user_invitation locks it, and a retry that adopted the account
  // has consumed it, so nothing is deleted once the invitation is gone, or once the
  // account belongs to another organization.
  let leaseToken: string | null = null
  try {
    leaseToken = await withPgTransaction(pg, async (tx) => {
      await lockRbacOrgsForInvitation(tx, [invitation.org_id])
      await lockInvitedUserRollback.run(tx, { claimStale: false, userId })
      await lockInvitedUserForRollback.run(tx, { userId })
      const pending = await lockPendingInvitation.run(tx, {
        magicInviteString: invitation.invite_magic_string,
      })
      if (pending.length === 0)
        return null
      // A separate statement after the lock is held, so its snapshot includes an
      // acceptance that committed while this transaction waited for the lock.
      const { adopted } = await checkInvitedUserAdopted.run(tx, { userId })
      if (adopted)
        return null
      // Persist a leased tombstone before committing so concurrent retries cannot
      // adopt the GoTrue account in the window before deleteUser completes.
      const { mark_invited_user_rollback_pending: token } = await markInvitedUserRollbackPending.run(tx, { userId })
      await deleteRoleBindingsForUser.run(tx, { principalType: 'user', principalId: userId })
      await deleteOrgUsersForUser.run(tx, { userId })
      await deleteUserById.run(tx, { userId })
      return token
    })
  }
  catch (error) {
    logRollbackError(c, 'claim', userId, error)
  }
  if (!leaseToken)
    return
  await deleteAuthUserAndClearRollbackTombstone(c, pg, userId, leaseToken)
}

async function insertUserRow(pg: PgClient, payload: { id: string, email: string, first_name: string, last_name: string, country: string | null, enable_notifications: boolean, opt_for_newsletters: boolean, created_via_invite?: boolean }): Promise<UserRow> {
  const baseParams = {
    id: payload.id,
    email: payload.email,
    firstName: payload.first_name,
    lastName: payload.last_name,
    country: payload.country ?? null,
    enableNotifications: payload.enable_notifications,
    optForNewsletters: payload.opt_for_newsletters,
  }
  if (payload.created_via_invite !== undefined) {
    return insertInvitedUser.run(pg, {
      ...baseParams,
      createdViaInvite: payload.created_via_invite,
    })
  }
  return insertInvitedUserLegacy.run(pg, baseParams)
}

type EnsurePublicUserOutcome
  = | { status: 'ready' }
    | { status: 'rollback_in_progress', claimedLeaseToken: string | null }

async function tryEnsurePublicUserRowInTransaction(
  pg: PgClient,
  userId: string,
  payload: { id: string, email: string, first_name: string, last_name: string, country: string | null, enable_notifications: boolean, opt_for_newsletters: boolean, created_via_invite?: boolean },
): Promise<EnsurePublicUserOutcome> {
  return withPgTransaction(pg, async (tx) => {
    const { lock_invited_user_rollback: rollbackState } = await lockInvitedUserRollback.run(tx, { claimStale: true, userId })
    if (rollbackState && rollbackState !== 'NONE') {
      const claimedLeaseToken = rollbackState.startsWith('CLAIMED:')
        ? rollbackState.slice('CLAIMED:'.length)
        : null
      return { status: 'rollback_in_progress', claimedLeaseToken }
    }
    const existingRow = (await userById(userId).run(tx))[0] ?? null
    if (existingRow)
      return { status: 'ready' }
    await insertUserRow(tx, payload)
    return { status: 'ready' }
  })
}

async function ensurePublicUserRowExists(
  c: Context,
  pg: PgClient,
  userId: string,
  invitation: InvitationRow,
  optForNewsletters: boolean,
) {
  const insertPayload = {
    id: userId,
    email: invitation.email,
    first_name: invitation.first_name,
    last_name: invitation.last_name,
    country: getRequestCountry(c),
    enable_notifications: true,
    opt_for_newsletters: optForNewsletters,
    created_via_invite: true,
  }

  let outcome: EnsurePublicUserOutcome | null = null
  let insertError: { message: string } | null = null
  try {
    outcome = await tryEnsurePublicUserRowInTransaction(pg, userId, insertPayload)
  }
  catch (error) {
    insertError = error as Error
  }

  // Log any initial error for observability during rollout
  if (insertError) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'ensurePublicUserRowExists: initial insert error',
      error: insertError,
    })
  }

  // Backward compatible rollout: if the column doesn't exist yet, retry without it.
  if (isMissingCreatedViaInviteColumnError(insertError)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'ensurePublicUserRowExists: created_via_invite column missing, retrying without it',
    })
    const { created_via_invite: _createdViaInvite, ...fallbackPayload } = insertPayload
    insertError = null
    try {
      outcome = await tryEnsurePublicUserRowInTransaction(pg, userId, fallbackPayload)
    }
    catch (error) {
      insertError = error as Error
    }
  }

  if (insertError) {
    return quickError(500, 'failed_to_accept_invitation', 'Failed to create user row', { error: insertError.message })
  }

  if (outcome?.status === 'rollback_in_progress') {
    if (outcome.claimedLeaseToken) {
      await deleteAuthUserAndClearRollbackTombstone(c, pg, userId, outcome.claimedLeaseToken)
    }
    return quickError(409, 'account_rollback_in_progress', 'Account setup is still being cleaned up, please retry', {
      error: 'User rollback in progress',
    })
  }
}

async function ensureOrgMembership(
  pg: PgClient,
  userId: string,
  invitation: { invite_magic_string: string, org_id: string },
) {
  let status: string | null | undefined
  try {
    // In a transaction: Hyperdrive can answer a bare SELECT of a writing
    // function from its query cache without running it.
    const result = await withPgTransaction(pg, tx => acceptTmpUserInvitation.run(tx, {
      inviteMagicString: invitation.invite_magic_string,
      userId,
    }))
    status = result.accept_tmp_user_invitation
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('Admins cannot elevate privileges!')) {
      return quickError(403, 'failed_to_accept_invitation', 'Invitation role exceeds inviter privileges', {
        error: message,
      })
    }
    if (message.includes('MEMBERSHIP_NOT_FINALIZED')) {
      return quickError(409, 'failed_to_accept_invitation', 'Invitation membership could not be finalized', {
        error: 'Pending org membership row missing or invalid',
      })
    }
    return quickError(500, 'failed_to_accept_invitation', 'Failed to accept invitation', { error: message })
  }

  if (status === 'OK')
    return

  if (status === 'USER_ROLLBACK_IN_PROGRESS') {
    return quickError(409, 'account_rollback_in_progress', 'Account setup is still being cleaned up, please retry', {
      error: 'User rollback in progress',
    })
  }

  if (status === 'NO_INVITE') {
    return quickError(404, 'failed_to_accept_invitation', 'Invitation not found', { error: 'Invitation not found' })
  }

  if (status === 'INVITER_NOT_FOUND') {
    return quickError(403, 'failed_to_accept_invitation', 'Invitation must be reissued before acceptance', {
      error: 'Missing invitation inviter',
    })
  }

  if (status === 'ALREADY_MEMBER') {
    return quickError(409, 'already_org_member', 'User is already a member of this organization', {
      error: 'User already has active org membership',
    })
  }

  if (status === 'MEMBERSHIP_NOT_FINALIZED') {
    return quickError(409, 'failed_to_accept_invitation', 'Invitation membership could not be finalized', {
      error: 'Pending org membership row missing or invalid',
    })
  }

  if (status === 'ROLE_NOT_FOUND') {
    return quickError(500, 'failed_to_accept_invitation', 'Failed to resolve RBAC role', { error: 'Role not found' })
  }

  return quickError(500, 'failed_to_accept_invitation', 'Failed to accept invitation', { error: status ?? 'Unknown status' })
}

app.post('/', async (c) => {
  let creationError: { status: number, code?: string } | undefined
  let membershipFinalized = false
  let telemetryUserId: string | undefined
  let telemetryInvitationId: number | undefined
  let pg: PgClient | undefined

  try {
    const rawBody = await parseBody<AcceptInvitation>(c)

    // First, validate base schema (without password policy checks)
    const baseValidationResult = safeParseSchema(baseInvitationSchema, rawBody)
    if (!baseValidationResult.success) {
      throw simpleError('invalid_json_body', 'Invalid request', { errors: baseValidationResult.error.message })
    }

    const baseBody = baseValidationResult.data
    const { password: _password, captchaToken: _captchaToken, magic_invite_string: _magicInviteString, ...baseBodyWithoutSecrets } = baseBody
    cloudlog({ requestId: c.get('requestId'), context: 'accept_invitation raw body', rawBody: baseBodyWithoutSecrets })

    pg = await getPgClient(c)

    // Get the invitation to find the org_id
    let invitation: InvitationRow | null
    try {
      invitation = await findTmpUserByMagicString.run(pg, {
        magicInviteString: baseBody.magic_invite_string,
      })
    }
    catch (invitationError) {
      return quickError(500, 'failed_to_accept_invitation', 'Failed to accept invitation get tmp_users', { error: (invitationError as Error).message })
    }

    if (!invitation) {
      return quickError(404, 'failed_to_accept_invitation', 'Invitation not found', { error: 'Invitation not found' })
    }

    telemetryInvitationId = invitation.id

    let existingUser: { id: string } | null
    try {
      existingUser = await findUserByEmail(pg, invitation.email)
    }
    catch (existingUserError) {
      return quickError(500, 'failed_to_accept_invitation', 'Failed to check existing account', { error: (existingUserError as Error).message })
    }
    telemetryUserId = existingUser?.id ?? invitation.future_uuid

    if (invitation.cancelled_at) {
      return quickError(410, 'invitation_cancelled', 'Invitation was cancelled', { error: 'Invitation was cancelled' })
    }

    // Get the org's password policy
    let org: { password_policy_config: unknown } | null
    try {
      org = (await orgById(invitation.org_id).run(pg))[0] ?? null
    }
    catch (orgError) {
      return quickError(500, 'failed_to_accept_invitation', 'Failed to get org password policy', { error: (orgError as Error).message })
    }
    if (!org) {
      return quickError(500, 'failed_to_accept_invitation', 'Failed to get org password policy', { error: 'JSON object requested, multiple (or no) rows returned' })
    }

    const captchaSecret = getEnv(c, 'CAPTCHA_SECRET_KEY')
    if (captchaSecret.length > 0 && !baseBody.captchaToken) {
      throw simpleError('invalid_request', 'Captcha token is required')
    }

    // Recovery + compatibility: if the user already exists, sign-in and finish the org membership.
    // This also recovers from partial failures where the user was created but the invite wasn't finalized.
    if (existingUser?.id) {
      telemetryUserId = existingUser.id
      const userAuth = gotrueAuth(c)
      const { data: session, error: sessionError } = await userAuth.signInWithPassword({
        email: invitation.email,
        password: baseBody.password,
        options: captchaSecret.length > 0 && baseBody.captchaToken
          ? { captchaToken: baseBody.captchaToken }
          : undefined,
      })

      if (sessionError) {
        return quickError(400, 'sign_in_failed', 'Sign in failed, please retry', { error: sessionError.message })
      }

      const userId = session.user?.id ?? existingUser.id
      const membershipError = await ensureOrgMembership(pg, userId, invitation)
      if (membershipError)
        return membershipError

      membershipFinalized = true
      await captureOrganizationInvitationPosthogEvent(c, {
        accountState: 'already_existed',
        event: 'organization_membership_invitation_accepted',
        flow: 'new_user_magic_link',
        invitationId: telemetryInvitationId,
        pendingInvitationCount: 1,
        userId,
      })

      return c.json({
        access_token: session.session?.access_token,
        refresh_token: session.session?.refresh_token,
      })
    }

    // Use org's password policy if enabled, otherwise use default (new user only)
    const policyConfig = org?.password_policy_config as unknown as PasswordPolicy | null
    const passwordPolicy: PasswordPolicy = policyConfig?.enabled
      ? {
          ...policyConfig,
          min_length: getEffectivePasswordMinLength(policyConfig.min_length),
        }
      : DEFAULT_PASSWORD_POLICY

    const passwordPolicyErrors = getPasswordPolicyValidationErrors(baseBody.password, passwordPolicy)
    if (passwordPolicyErrors.length > 0) {
      throw simpleError('invalid_password', 'Password does not meet requirements', {
        errors: passwordPolicyErrors,
        policy: {
          min_length: passwordPolicy.min_length,
          require_uppercase: passwordPolicy.require_uppercase,
          require_number: passwordPolicy.require_number,
          require_special: passwordPolicy.require_special,
        },
      })
    }

    const body = {
      ...baseBody,
      password: baseBody.password,
    }
    const { password: _pwd, captchaToken: _cap, magic_invite_string: _magicInviteString2, ...bodyWithoutSecrets } = body
    cloudlog({ requestId: c.get('requestId'), context: 'accept_invitation validated body', body: bodyWithoutSecrets })

    // Take the invitation's user ID and store a new one for the next attempt, so no two
    // attempts ever create the same GoTrue ID. A rollback deletes by ID and can run late:
    // reusing the ID would let it delete the account of a later, successful attempt.
    // The ID must come from this write, as invitation.future_uuid can be a cached read.
    let claimedUserId: string | undefined
    try {
      claimedUserId = (await claimInvitedUserId.run(pg, { magicInviteString: body.magic_invite_string }))?.user_id
    }
    catch (claimError) {
      return quickError(500, 'failed_to_accept_invitation', 'Failed to accept invitation claim user id', { error: (claimError as Error).message })
    }
    if (!claimedUserId)
      return quickError(404, 'failed_to_accept_invitation', 'Invitation not found', { error: 'Invitation not found' })
    telemetryUserId = claimedUserId

    // here the real magic happens
    const { data: user, error: userError } = await gotrueAdmin(c).createUser({
      email: invitation.email,
      password: body.password,
      email_confirm: true,
      id: claimedUserId,
    })

    if (userError || !user) {
      if (isUserAlreadyExistsAuthError(userError)) {
      // Possible partial state: auth user exists but public.users is missing.
        const userAuth = gotrueAuth(c)
        const { data: session, error: sessionError } = await userAuth.signInWithPassword({
          email: invitation.email,
          password: body.password,
          options: captchaSecret.length > 0 && body.captchaToken
            ? { captchaToken: body.captchaToken }
            : undefined,
        })
        if (!sessionError && session.user?.id) {
          telemetryUserId = session.user.id
          const publicUserError = await ensurePublicUserRowExists(c, pg, session.user.id, invitation, body.opt_for_newsletters)
          if (publicUserError)
            return publicUserError

          const membershipError = await ensureOrgMembership(pg, session.user.id, invitation)
          if (membershipError)
            return membershipError

          membershipFinalized = true
          await captureOrganizationInvitationPosthogEvent(c, {
            accountState: 'already_existed',
            event: 'organization_membership_invitation_accepted',
            flow: 'new_user_magic_link',
            invitationId: telemetryInvitationId,
            pendingInvitationCount: 1,
            userId: session.user.id,
          })

          return c.json({
            access_token: session.session?.access_token,
            refresh_token: session.session?.refresh_token,
          })
        }

        return quickError(409, 'user_already_exists', 'Account already exists. Please login and accept the invitation from the dashboard.', {
          error: userError?.message ?? 'User already exists',
        })
      }
      creationError = { status: userError?.status ?? 0, code: userError?.code }
      if (userError?.status === 422 && isWeakPasswordError(userError))
        return simpleError('invalid_password', isLeakedPasswordError(userError) ? LEAKED_PASSWORD_MESSAGE : 'Password does not meet requirements')
      return quickError(500, 'failed_to_accept_invitation', 'Failed to accept invitation createUser', { error: userError?.message ?? 'Unknown error' })
    }

    telemetryUserId = user.user.id

    let didRollback = false
    try {
    // TODO: improve error handling
      const insertUserPayload = {
        id: user.user.id,
        email: invitation.email,
        first_name: invitation.first_name,
        last_name: invitation.last_name,
        country: getRequestCountry(c),
        enable_notifications: true,
        opt_for_newsletters: body.opt_for_newsletters,
        created_via_invite: true,
      }

      let userNormalTableError: { message: string } | null = null
      let data: UserRow | null = null
      try {
        data = await insertUserRow(pg, insertUserPayload)
      }
      catch (error) {
        userNormalTableError = error as Error
      }

      // Log any initial error for observability during rollout
      if (userNormalTableError) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'accept_invitation: initial user insert error',
          error: userNormalTableError,
        })
      }

      // Backward compatible rollout: if the column doesn't exist yet, retry without it.
      if (isMissingCreatedViaInviteColumnError(userNormalTableError)) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'accept_invitation: created_via_invite column missing, retrying without it',
        })
        const { created_via_invite: _createdViaInvite, ...fallbackPayload } = insertUserPayload
        userNormalTableError = null
        try {
          data = await insertUserRow(pg, fallbackPayload)
        }
        catch (error) {
          userNormalTableError = error as Error
        }
      }

      if (userNormalTableError) {
        didRollback = true
        await rollbackCreatedUser(c, pg, user.user.id, invitation)
        return quickError(500, 'failed_to_accept_invitation', 'Failed to accept invitation insert', { error: userNormalTableError.message })
      }

      await syncUserPreferenceTags(c, invitation.email, data)

      // let's now login the user in. The rough idea is that we will create a session and then return the session to the client
      // then the client will use the session to redirect to login page.
      const userAuth = gotrueAuth(c)
      const { data: session, error: sessionError } = await userAuth.signInWithPassword({
        email: invitation.email,
        password: body.password,
        options: captchaSecret.length > 0 && body.captchaToken
          ? { captchaToken: body.captchaToken }
          : undefined,
      })

      if (sessionError) {
      // Rollback so retrying the same invitation does not get stuck on `createUser`.
        didRollback = true
        await rollbackCreatedUser(c, pg, user.user.id, invitation)
        return quickError(400, 'sign_in_failed', 'Sign in failed, please retry', { error: sessionError.message })
      }

      const membershipError = await ensureOrgMembership(pg, user.user.id, invitation)
      if (membershipError) {
        didRollback = true
        await rollbackCreatedUser(c, pg, user.user.id, invitation)
        return membershipError
      }
      membershipFinalized = true
      await captureOrganizationInvitationPosthogEvent(c, {
        accountState: 'created',
        event: 'organization_membership_invitation_accepted',
        flow: 'new_user_magic_link',
        invitationId: telemetryInvitationId,
        pendingInvitationCount: 1,
        userId: user.user.id,
      })

      return c.json({
        access_token: session.session?.access_token,
        refresh_token: session.session?.refresh_token,
      })
    }
    catch (e) {
      if (!didRollback && !membershipFinalized) {
        await rollbackCreatedUser(c, pg, user.user.id, invitation)
      }
      throw e
    }
  }
  catch (error) {
    if (telemetryUserId && !membershipFinalized) {
      await captureOrganizationInvitationPosthogEvent(c, {
        event: 'organization_membership_invitation_failed',
        creationError,
        failureReason: creationError ? 'account_creation_failed' : sanitizeOrganizationInvitationFailureReason(error, 'acceptance_failed'),
        flow: 'new_user_magic_link',
        pendingInvitationCount: 1,
        userId: telemetryUserId,
      })
    }
    throw error
  }
  finally {
    if (pg)
      closeClient(c, pg)
  }
})
