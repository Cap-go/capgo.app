import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../../utils/hono.ts'
import type { Database } from '../../../utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { BRES, quickError, simpleError } from '../../../utils/hono.ts'
import { cloudlog } from '../../../utils/logging.ts'
import type { PgClient, PgQueryClient } from '../../../utils/pg.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgExecutor, getPgClient, releasePgClient } from '../../../utils/pg.ts'
import { checkPermission, checkPermissionPg } from '../../../utils/rbac.ts'
import { limit, where } from '../../../utils/reylo_clauses.ts'
import { safeParseSchema } from '../../../utils/schema_validation.ts'
import { usersRef } from '../../../utils/shared_queries/identity.generated.ts'
import { userById } from '../../../utils/shared_queries/lookups.ts'
import { lockRbacOrg, lockUserOrgApikeyPrincipals } from '../../../utils/shared_queries/ops.generated.ts'
import {
  deleteOrgBaseMembership,
  getMemberRemovalRanks as getMemberRemovalRanksQuery,
  getOrgBaseMembership,
} from '../../queries.generated.ts'

const deleteBodySchema = z.object({
  orgId: z.string().uuid(),
  email: z.email(),
})

interface MemberRemovalRanks {
  caller_max_rank: number | bigint | string | null
  target_max_rank: number | bigint | string | null
}

interface MemberRemovalRequest {
  orgId: string
  email: string
}

type PgSession = ReturnType<typeof getPgExecutor>

function priorityRank(value: number | bigint | string | null | undefined): number {
  const rank = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(rank) ? rank : 0
}

async function resolveMemberRemovalTargetUserId(
  pgPool: PgClient,
  auth: AuthInfo,
  body: MemberRemovalRequest,
  canManageRoles: boolean,
): Promise<string> {
  if (canManageRoles) {
    let rows: { id: string }[]
    try {
      rows = await usersRef.extend(where`${usersRef.$email} = ${body.email}`, limit(2)).run(pgPool)
    }
    catch (error) {
      throw quickError(500, 'error_deleting_user_from_organization', 'Error finding user', { orgId: body.orgId }, error)
    }

    const userData = rows.length === 1 ? rows[0] : null
    if (!userData)
      throw quickError(404, 'user_not_found', 'User not found')
    return userData.id
  }

  if (auth.authType !== 'jwt')
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })

  let callerData: { id: string, email: string | null } | null
  try {
    callerData = (await userById(auth.userId).run(pgPool))[0] ?? null
  }
  catch (error) {
    throw quickError(500, 'error_deleting_user_from_organization', 'Error verifying caller account', { orgId: body.orgId }, error)
  }

  if (!callerData || callerData.email?.toLowerCase() !== body.email.toLowerCase())
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })
  return callerData.id
}

async function getMemberRemovalRanks(
  pgClient: PgQueryClient,
  authType: 'apikey' | 'jwt',
  callerPrincipalId: string,
  orgId: string,
  targetUserId: string,
): Promise<MemberRemovalRanks> {
  return await getMemberRemovalRanksQuery.run(pgClient, {
    callerPrincipalId,
    orgId,
    targetUserId,
    authType,
  })
}

async function assertMemberRemovalAuthorizedAfterLock(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  body: MemberRemovalRequest,
  targetUserId: string,
  dbClient: PgQueryClient,
): Promise<void> {
  const pinnedPgSession = getPgExecutor(dbClient as unknown as Awaited<ReturnType<typeof getPgClient>>) as PgSession
  const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
  const canManageRoles = await checkPermissionPg(
    c,
    'org.update_user_roles',
    { orgId: body.orgId },
    pinnedPgSession,
    auth.userId,
    apikeyString,
  )
  const isSelfRemoval = auth.authType === 'jwt' && targetUserId === auth.userId
  if (!canManageRoles && !isSelfRemoval)
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })

  if (!canManageRoles || isSelfRemoval)
    return

  const callerPrincipalId = auth.authType === 'apikey' ? auth.apikey!.rbac_id : auth.userId
  const ranks = await getMemberRemovalRanks(dbClient, auth.authType, callerPrincipalId, body.orgId, targetUserId)
  if (priorityRank(ranks.target_max_rank) > priorityRank(ranks.caller_max_rank)) {
    throw quickError(403, 'cannot_delete_higher_priority_role', 'Cannot delete a member with a role higher than your own', { orgId: body.orgId })
  }
}

export async function deleteMember(c: Context<MiddlewareKeyVariables>, bodyRaw: unknown, _apikey: Database['public']['Tables']['apikeys']['Row']) {
  const bodyParsed = safeParseSchema(deleteBodySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  const body = bodyParsed.data
  const auth = c.get('auth')
  if (!auth?.userId) {
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })
  }

  // Arbitrary target lookup stays behind role-management permission to avoid user enumeration.
  const canManageRoles = await checkPermission(c, 'org.update_user_roles', { orgId: body.orgId })
  const pgPool = await getPgClient(c)
  try {
    const targetUserId = await resolveMemberRemovalTargetUserId(pgPool, auth, body, canManageRoles)

    let existingMembership: { org_id: string, user_id: string } | null = null
    try {
      existingMembership = await getOrgBaseMembership.run(pgPool, {
        userId: targetUserId,
        orgId: body.orgId,
      })
    }
    catch (membershipLookupError) {
      throw quickError(500, 'error_deleting_user_from_organization', 'Error finding user organization membership', { orgId: body.orgId }, membershipLookupError)
    }

    if (!existingMembership) {
      throw quickError(404, 'organization_member_not_found', 'User is not a member of this organization', { orgId: body.orgId, email: body.email })
    }

    await removeMember(c, pgPool, auth, body, targetUserId)
  }
  finally {
    closeClient(c, pgPool)
  }

  return c.json(BRES)
}

async function removeMember(c: Context<MiddlewareKeyVariables>, pgPool: PgClient, auth: AuthInfo, body: MemberRemovalRequest, targetUserId: string) {
  // Pin the transaction to one connection: rank read, cleanup, and membership deletion
  // must share the organization lock with every RBAC mutation trigger.
  let dbClient: PgQueryClient | undefined
  let transactionOpen = false
  cloudlog({ requestId: c.get('requestId'), message: 'targetUserId', data: targetUserId })
  cloudlog({ requestId: c.get('requestId'), message: 'body.orgId', data: body.orgId })
  try {
    dbClient = await checkoutPgClient(pgPool)
    await beginWriteTransaction(dbClient)
    transactionOpen = true
    // The member's API keys lose their bindings in this org: lock those principals
    // before the org, the order PUT /apikey uses.
    await lockUserOrgApikeyPrincipals.run(dbClient, { userId: targetUserId, orgIds: [body.orgId] })
    await lockRbacOrg.run(dbClient, { orgId: body.orgId })
    await assertMemberRemovalAuthorizedAfterLock(c, auth, body, targetUserId, dbClient)

    // The base-row AFTER DELETE trigger atomically revokes direct/group/key access,
    // channel overrides, and any remaining scoped org_users rows in this org.
    const deletedMemberships = await deleteOrgBaseMembership.run(dbClient, {
      userId: targetUserId,
      orgId: body.orgId,
    })

    if (deletedMemberships.length < 1) {
      throw quickError(404, 'organization_member_not_found', 'User is not a member of this organization', { orgId: body.orgId, email: body.email })
    }

    await dbClient.query('COMMIT')
  }
  catch (error) {
    if (dbClient && transactionOpen)
      await dbClient.query('ROLLBACK').catch(() => {})

    const message = error instanceof Error ? error.message : ''
    if (message.includes('CANNOT_DELETE_LAST_SUPER_ADMIN_BINDING') || message.includes('CANNOT_REMOVE_LAST_EFFECTIVE_SUPER_ADMIN')) {
      throw simpleError('CANNOT_REMOVE_LAST_SUPER_ADMIN', 'Cannot remove the last super admin from the organization', { orgId: body.orgId })
    }
    if (error instanceof HTTPException) {
      throw error
    }
    throw quickError(500, 'error_deleting_user_from_organization', 'Error deleting user from organization', { orgId: body.orgId }, error)
  }
  finally {
    releasePgClient(pgPool, dbClient)
  }

  cloudlog({ requestId: c.get('requestId'), message: 'User deleted from organization', data: { user_id: targetUserId, org_id: body.orgId } })
}
