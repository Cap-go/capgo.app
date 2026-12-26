import type { AuthInfo } from '../utils/hono.ts'
import type { groupsRef } from '../utils/shared_queries/identity.generated.ts'
import { HTTPException } from 'hono/http-exception'
import { createHono, quickError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { orgBillingGate, requireOrgBillingActive, withServicePg } from '../utils/org_billing_gate.ts'
import { closeClient, getPgClient, getPgExecutor } from '../utils/pg.ts'
import { listActiveGroupRoleBindingScopes } from '../utils/queries.generated.ts'
import { checkPermission, checkPermissionPg, getGroupRolePermissionError, getRequestApikeyString, isStaleGroupBinding } from '../utils/rbac.ts'
import { version } from '../utils/version.ts'
import {
  checkPrincipalCanManageGroupRank,
  deleteGroupById,
  deleteGroupMember,
  deleteGroupRoleBindings,
  insertGroup,
  insertGroupMember,
  listGroupMembersWithEmail,
  updateGroup,
} from './auth_queries.generated.ts'
import { activeUserOrgRoleBinding, groupById, groupMember, groupsByOrg } from './identity_queries.ts'
import {
  addGroupMemberBodyHook,
  addGroupMemberBodySchema,
  createGroupBodyHook,
  createGroupBodySchema,
  groupIdParamSchema,
  groupMemberParamSchema,
  invalidGroupIdHook,
  invalidGroupMemberParamHook,
  invalidOrgIdHook,
  orgIdParamSchema,
  updateGroupBodyHook,
  updateGroupBodySchema,
  validateJsonBody,
  validateParam,
} from './rbac_validation.ts'
import { lockRbacOrgs } from './role_bindings.ts'

export const app = createHono('', version)

app.use('*', useCors)
app.use('*', middlewareAuth())
type PgSession = ReturnType<typeof getPgExecutor>

// Paywall (no-op without Stripe): the org of `:org_id`, or of the group in `:group_id`.
// Attached after `validateParam` so malformed UUIDs return 400 validation errors instead of 402.
const groupsBillingGate = orgBillingGate({
  resolve: async (c) => {
    const orgId = c.req.param('org_id')
    if (orgId)
      return { orgId }
    const groupId = c.req.param('group_id')
    if (!groupId)
      return null
    return withServicePg(c, async (pgClient) => {
      const [group] = await groupById(groupId).run(getPgExecutor(pgClient))
      return group?.org_id ? { orgId: group.org_id } : null
    })
  },
})

interface GroupRankPrincipal {
  principalType: 'user' | 'apikey'
  principalId: string
}

function getGroupRankPrincipal(auth: AuthInfo): GroupRankPrincipal | null {
  if (auth.authType === 'apikey') {
    if (!auth.apikey?.rbac_id)
      return null

    return {
      principalType: 'apikey',
      principalId: auth.apikey.rbac_id,
    }
  }

  return {
    principalType: 'user',
    principalId: auth.userId,
  }
}

async function canManageGroupRank(
  pgSession: PgSession,
  auth: AuthInfo,
  groupId: string,
): Promise<boolean> {
  const principal = getGroupRankPrincipal(auth)
  if (!principal)
    return false

  const result = await checkPrincipalCanManageGroupRank.run(pgSession, {
    principalType: principal.principalType,
    principalId: principal.principalId,
    groupId,
  })

  return result.allowed === true
}

async function canManageGroupRoles(
  c: Parameters<typeof checkPermission>[0],
  pgSession: PgSession,
  orgId: string,
): Promise<boolean> {
  const auth = c.get('auth')
  if (!auth?.userId) {
    return false
  }

  return await checkPermissionPg(
    c,
    'org.update_user_roles',
    { orgId },
    pgSession,
    auth.userId,
    auth.apikey?.key ?? c.get('capgkey') ?? null,
  )
}

type GroupRecord = groupsRef.Row

async function loadGroupLockOrgId(
  pgSession: PgSession,
  groupId: string,
): Promise<string | null> {
  const [group] = await groupById(groupId).run(pgSession)

  return group?.org_id ?? null
}

async function withLockedGroup<T>(
  pgSession: PgSession,
  groupId: string,
  operation: (txPgSession: PgSession, group: GroupRecord) => Promise<T>,
): Promise<T | null> {
  const lockOrgId = await loadGroupLockOrgId(pgSession, groupId)
  if (!lockOrgId)
    return null

  return await pgSession.transaction(async (tx) => {
    const txPgSession = tx as unknown as PgSession
    await lockRbacOrgs(txPgSession, [lockOrgId])
    const [group] = await groupById(groupId).run(txPgSession)
    if (!group)
      return null
    return await operation(txPgSession, group)
  })
}

function isLastEffectiveSuperAdminError(error: unknown): boolean {
  let currentError = error
  for (let depth = 0; depth < 4 && currentError !== null && currentError !== undefined; depth += 1) {
    const errorRecord = typeof currentError === 'object'
      ? currentError as { cause?: unknown, message?: unknown }
      : null
    let errorMessage = ''
    if (typeof errorRecord?.message === 'string')
      errorMessage = errorRecord.message
    else if (typeof currentError === 'string')
      errorMessage = currentError
    if (errorMessage.includes('CANNOT_REMOVE_LAST_EFFECTIVE_SUPER_ADMIN'))
      return true
    currentError = errorRecord?.cause
  }
  return false
}

// GET /private/groups/:org_id - List groups for an org
app.get('/:org_id', validateParam(orgIdParamSchema, invalidOrgIdHook), groupsBillingGate, async (c) => {
  const { org_id: orgId } = c.req.valid('param')
  const userId = c.get('auth')?.userId

  if (!userId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  if (!(await checkPermission(c, 'org.update_user_roles', { orgId }))) {
    return c.json({ error: 'Forbidden' }, 403)
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    // Fetch groups
    const groups = await groupsByOrg(orgId).run(pgSession)

    return c.json(groups.map(({ id, name, description, is_system, created_at }) => ({ id, name, description, is_system, created_at })))
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'groups_fetch_failed',
      orgId,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

// POST /private/groups/:org_id - Create a group
app.post(
  '/:org_id',
  validateParam(orgIdParamSchema, invalidOrgIdHook), groupsBillingGate,
  async (c) => {
    const { org_id: orgId } = c.req.valid('param')
    const userId = c.get('auth')?.userId

    if (!userId) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    if (!(await checkPermission(c, 'org.update_user_roles', { orgId }))) {
      return c.json({ error: 'Forbidden - Admin rights required' }, 403)
    }

    const bodyResult = await validateJsonBody(c, createGroupBodySchema, createGroupBodyHook)
    if (!bodyResult.ok) {
      return bodyResult.response
    }

    const { name, description } = bodyResult.data

    let pgClient
    try {
      pgClient = await getPgClient(c)
      const pgSession = getPgExecutor(pgClient)

      // Create the group
      const group = await insertGroup.run(pgSession, {
        orgId,
        name,
        description: description || null,
        createdBy: userId,
      })

      return c.json(group)
    }
    catch (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'group_create_failed',
        orgId,
        error,
      })
      return c.json({ error: 'Internal server error' }, 500)
    }
    finally {
      if (pgClient) {
        await closeClient(c, pgClient)
      }
    }
  },
)

// PUT /private/groups/:group_id - Update a group
app.put(
  '/:group_id',
  validateParam(groupIdParamSchema, invalidGroupIdHook), groupsBillingGate,
  async (c) => {
    const { group_id: groupId } = c.req.valid('param')
    const auth = c.get('auth')
    const userId = auth?.userId

    if (!auth || !userId) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    let pgClient
    try {
      pgClient = await getPgClient(c)
      const pgSession = getPgExecutor(pgClient)
      const result = await withLockedGroup(pgSession, groupId, async (txPgSession, group) => {
        if (group.is_system) {
          return { ok: false as const, response: c.json({ error: 'Cannot modify system group' }, 403) }
        }

        if (!(await canManageGroupRoles(c, txPgSession, group.org_id))) {
          return { ok: false as const, response: c.json({ error: 'Forbidden - Admin rights required' }, 403) }
        }

        if (!(await canManageGroupRank(txPgSession, auth, groupId))) {
          return { ok: false as const, response: c.json({ error: 'Forbidden - Cannot manage a group with higher privileges than your own' }, 403) }
        }

        const bodyResult = await validateJsonBody(c, updateGroupBodySchema, updateGroupBodyHook)
        if (!bodyResult.ok) {
          return { ok: false as const, response: bodyResult.response }
        }

        const { name, description } = bodyResult.data
        const updated = await updateGroup.run(txPgSession, {
          name: name || group.name,
          description: description !== undefined ? description : group.description,
          groupId,
        })

        return { ok: true as const, data: updated }
      })

      if (!result) {
        return c.json({ error: 'Group not found' }, 404)
      }
      if (!result.ok) {
        return result.response
      }

      return c.json(result.data)
    }
    catch (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'group_update_failed',
        groupId,
        error,
      })
      return c.json({ error: 'Internal server error' }, 500)
    }
    finally {
      if (pgClient) {
        await closeClient(c, pgClient)
      }
    }
  },
)

// DELETE /private/groups/:group_id - Delete a group
app.delete('/:group_id', validateParam(groupIdParamSchema, invalidGroupIdHook), groupsBillingGate, async (c) => {
  const { group_id: groupId } = c.req.valid('param')
  const auth = c.get('auth')
  const userId = auth?.userId

  if (!auth || !userId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    const result = await withLockedGroup(pgSession, groupId, async (txPgSession, group) => {
      if (group.is_system) {
        return { ok: false as const, response: c.json({ error: 'Cannot delete system group' }, 403) }
      }

      if (!(await canManageGroupRoles(c, txPgSession, group.org_id))) {
        return { ok: false as const, response: c.json({ error: 'Forbidden - Admin rights required' }, 403) }
      }

      if (!(await canManageGroupRank(txPgSession, auth, groupId))) {
        return { ok: false as const, response: c.json({ error: 'Forbidden - Cannot manage a group with higher privileges than your own' }, 403) }
      }

      await deleteGroupRoleBindings.run(txPgSession, { groupId })

      await deleteGroupById.run(txPgSession, { groupId })

      return { ok: true as const }
    })

    if (!result) {
      return c.json({ error: 'Group not found' }, 404)
    }
    if (!result.ok) {
      return result.response
    }

    return c.json({ success: true })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'group_delete_failed',
      groupId,
      error,
    })
    if (isLastEffectiveSuperAdminError(error))
      return c.json({ error: 'Cannot remove the last org_super_admin' }, 409)
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

app.get('/:group_id/stale-bindings', validateParam(groupIdParamSchema, invalidGroupIdHook), groupsBillingGate, async (c) => {
  const { group_id: groupId } = c.req.valid('param')
  const auth = c.get('auth')
  if (!auth?.userId)
    throw quickError(401, 'unauthorized', 'Unauthorized')

  return withServicePg(c, async (pg) => {
    const session = getPgExecutor(pg)
    const orgId = await loadGroupLockOrgId(session, groupId)
    if (!orgId || !(await canManageGroupRoles(c, session, orgId)))
      throw quickError(403, 'forbidden', 'Forbidden')

    await requireOrgBillingActive(c, { orgId }, { callerAuthorized: true })
    const bindings = await listActiveGroupRoleBindingScopes.run(session, {
      groupId, orgId, callerUserId: auth.userId, callerApikey: getRequestApikeyString(c),
    })
    return c.json(bindings.filter(isStaleGroupBinding).map(binding => binding.id))
  })
})

// GET /private/groups/:group_id/members - Group members
app.get('/:group_id/members', validateParam(groupIdParamSchema, invalidGroupIdHook), groupsBillingGate, async (c) => {
  const { group_id: groupId } = c.req.valid('param')
  const auth = c.get('auth')
  const userId = auth?.userId

  if (!auth || !userId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    // Fetch the group and verify access
    const [group] = await groupById(groupId).run(pgSession)

    if (!group) {
      return c.json({ error: 'Group not found' }, 404)
    }
    const isDirectMember = auth.authType === 'jwt'
      && (await groupMember(groupId, auth.userId).run(pgSession)).length > 0

    if (!isDirectMember) {
      const canManageGroup = await checkPermission(c, 'org.update_user_roles', { orgId: group.org_id })
      if (!canManageGroup || !(await canManageGroupRank(pgSession, auth, groupId))) {
        throw quickError(403, 'forbidden', 'Forbidden')
      }
    }
    await requireOrgBillingActive(c, { orgId: group.org_id }, { callerAuthorized: true })

    // Fetch members with details
    const members = await listGroupMembersWithEmail.run(pgSession, { groupId })

    return c.json(members)
  }
  catch (error) {
    if (error instanceof HTTPException) {
      throw error
    }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'group_members_fetch_failed',
      groupId,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

// POST /private/groups/:group_id/members - Add a member
app.post(
  '/:group_id/members',
  validateParam(groupIdParamSchema, invalidGroupIdHook), groupsBillingGate,
  async (c) => {
    const { group_id: groupId } = c.req.valid('param')
    const auth = c.get('auth')
    const userId = auth?.userId

    if (!auth || !userId) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    let pgClient
    let targetUserId: string | undefined
    try {
      pgClient = await getPgClient(c)
      const pgSession = getPgExecutor(pgClient)
      const result = await withLockedGroup(pgSession, groupId, async (txPgSession, group) => {
        if (!(await canManageGroupRoles(c, txPgSession, group.org_id))) {
          return { ok: false as const, response: c.json({ error: 'Forbidden - Admin rights required' }, 403) }
        }

        const bodyResult = await validateJsonBody(c, addGroupMemberBodySchema, addGroupMemberBodyHook)
        if (!bodyResult.ok) {
          return { ok: false as const, response: bodyResult.response }
        }

        targetUserId = bodyResult.data.user_id
        const [targetRbacAccess] = await activeUserOrgRoleBinding(targetUserId, group.org_id).run(txPgSession)

        if (!targetRbacAccess) {
          return { ok: false as const, response: c.json({ error: 'User is not a member of this org' }, 400) }
        }

        if (!(await canManageGroupRank(txPgSession, auth, groupId))) {
          return { ok: false as const, response: c.json({ error: 'Forbidden - Cannot manage a group with higher privileges than your own' }, 403) }
        }

        const [existingMember] = await groupMember(groupId, targetUserId).run(txPgSession)
        if (existingMember) {
          return { ok: true as const, data: { message: 'User already in group' } }
        }

        const permissionError = await getGroupRolePermissionError(txPgSession, userId, groupId, group.org_id, getRequestApikeyString(c))
        if (permissionError) {
          throw quickError(403, 'group_member_permission_denied', permissionError)
        }

        const member = await insertGroupMember.run(txPgSession, {
          groupId,
          userId: targetUserId,
          addedBy: userId,
        })

        if (member) {
          return { ok: true as const, data: member }
        }

        const [memberAfterInsert] = await groupMember(groupId, targetUserId).run(txPgSession)
        if (memberAfterInsert) {
          return { ok: true as const, data: { message: 'User already in group' } }
        }

        throw quickError(500, 'group_member_add_failed', 'Failed to add group member')
      })

      if (!result) {
        return c.json({ error: 'Group not found' }, 404)
      }
      if (!result.ok) {
        return result.response
      }

      return c.json(result.data)
    }
    catch (error) {
      if (error instanceof HTTPException) {
        throw error
      }
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'group_member_add_failed',
        groupId,
        targetUserId,
        error,
      })
      return c.json({ error: 'Internal server error' }, 500)
    }
    finally {
      if (pgClient) {
        await closeClient(c, pgClient)
      }
    }
  },
)

// DELETE /private/groups/:group_id/members/:user_id - Remove a member
app.delete('/:group_id/members/:user_id', validateParam(groupMemberParamSchema, invalidGroupMemberParamHook), groupsBillingGate, async (c) => {
  const { group_id: groupId, user_id: targetUserId } = c.req.valid('param')
  const auth = c.get('auth')
  const userId = auth?.userId

  if (!auth || !userId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    const result = await withLockedGroup(pgSession, groupId, async (txPgSession, group) => {
      if (!(await canManageGroupRoles(c, txPgSession, group.org_id))) {
        return { ok: false as const, response: c.json({ error: 'Forbidden - Admin rights required' }, 403) }
      }

      if (!(await canManageGroupRank(txPgSession, auth, groupId))) {
        return { ok: false as const, response: c.json({ error: 'Forbidden - Cannot manage a group with higher privileges than your own' }, 403) }
      }

      await deleteGroupMember.run(txPgSession, {
        groupId,
        userId: targetUserId,
      })

      return { ok: true as const }
    })

    if (!result) {
      return c.json({ error: 'Group not found' }, 404)
    }
    if (!result.ok) {
      return result.response
    }

    return c.json({ success: true })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'group_member_remove_failed',
      groupId,
      targetUserId,
      error,
    })
    if (isLastEffectiveSuperAdminError(error))
      return c.json({ error: 'Cannot remove the last org_super_admin' }, 409)
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})
