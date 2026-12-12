import type { ReyloRows } from '../reylo.generated.ts'
import type { AuthInfo } from '../utils/hono.ts'
import { sValidator } from '@hono/standard-validator'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { HTTPException } from 'hono/http-exception'
import { createHono, quickError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient } from '../utils/pg.ts'
import { checkPermission, checkPermissionPg } from '../utils/rbac.ts'
import { version } from '../utils/version.ts'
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
} from './rbac_validation.ts'
import { lockRbacOrgs } from './role_bindings.ts'

export const app = createHono('', version)

app.use('*', useCors)
app.use('*', middlewareAuth())
type PgSession = ReturnType<typeof getPgExecutor>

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

  const result = await pgSession.execute<ReyloRows['canManageGroupRank']>(sql`
    SELECT public.principal_can_manage_group_rank(
      ${principal.principalType}::text,
      ${principal.principalId}::uuid,
      ${groupId}::uuid
    ) AS allowed
  `)

  return result.rows[0]?.allowed === true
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

type GroupRecord = ReyloRows['groups.group2']

async function loadGroupLockOrgId(
  pgSession: PgSession,
  groupId: string,
): Promise<string | null> {
  const [group] = await pgSession.execute<ReyloRows['loadGroupLockOrgId.group']>(sql`
    SELECT groups.org_id AS "orgId"
    FROM public.groups
    WHERE groups.id = ${groupId}
    LIMIT 1
  `).then(result => result.rows)

  return group?.orgId ?? null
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
    const [group] = await txPgSession.execute<ReyloRows['withLockedGroup.group']>(sql`
      SELECT id, org_id, name, description, is_system, created_by, created_at
      FROM public.groups
      WHERE groups.id = ${groupId}
      LIMIT 1
    `).then(result => result.rows)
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
app.get('/:org_id', sValidator('param', orgIdParamSchema, invalidOrgIdHook), async (c) => {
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
    const groups = await pgSession.execute<ReyloRows['groups.groups']>(sql`
      SELECT groups.id,
             groups.name,
             groups.description,
             groups.is_system,
             groups.created_at
      FROM public.groups
      WHERE groups.org_id = ${orgId}
      ORDER BY groups.name
    `).then(result => result.rows)

    return c.json(groups)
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
  sValidator('param', orgIdParamSchema, invalidOrgIdHook),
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
      const [group] = await pgSession.execute<ReyloRows['groups.group']>(sql`
        INSERT INTO public.groups (org_id, name, description, created_by, is_system)
        VALUES (${orgId}, ${name}, ${description || null}, ${userId}, false)
        RETURNING id, org_id, name, description, is_system, created_by, created_at
      `).then(result => result.rows)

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
  sValidator('param', groupIdParamSchema, invalidGroupIdHook),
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
        const [updated] = await txPgSession.execute<ReyloRows['groups.updated']>(sql`
          UPDATE public.groups
          SET name = ${name || group.name}, description = ${description !== undefined ? description : group.description}
          WHERE groups.id = ${groupId}
          RETURNING id, org_id, name, description, is_system, created_by, created_at
        `).then(result => result.rows)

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
app.delete('/:group_id', sValidator('param', groupIdParamSchema, invalidGroupIdHook), async (c) => {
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

      await txPgSession.execute(sql`
        DELETE FROM public.role_bindings
        WHERE (role_bindings.principal_type = 'group' AND role_bindings.principal_id = ${groupId})
      `)

      await txPgSession.execute(sql`
        DELETE FROM public.groups
        WHERE groups.id = ${groupId}
      `)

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

// GET /private/groups/:group_id/members - Group members
app.get('/:group_id/members', sValidator('param', groupIdParamSchema, invalidGroupIdHook), async (c) => {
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
    const [group] = await pgSession.execute<ReyloRows['groups.group2']>(sql`
      SELECT id, org_id, name, description, is_system, created_by, created_at
      FROM public.groups
      WHERE groups.id = ${groupId}
      LIMIT 1
    `).then(result => result.rows)

    if (!group) {
      return c.json({ error: 'Group not found' }, 404)
    }
    const isDirectMember = auth.authType === 'jwt'
      && await pgSession.execute<ReyloRows['groups.isDirectMember']>(sql`
        SELECT group_members.user_id AS "userId"
        FROM public.group_members
        WHERE (group_members.group_id = ${groupId} AND group_members.user_id = ${auth.userId})
        LIMIT 1
      `).then(result => result.rows)
        .then(rows => rows.length > 0)

    if (!isDirectMember) {
      const canManageGroup = await checkPermission(c, 'org.update_user_roles', { orgId: group.org_id })
      if (!canManageGroup || !(await canManageGroupRank(pgSession, auth, groupId))) {
        throw quickError(403, 'forbidden', 'Forbidden')
      }
    }

    // Fetch members with details
    const members = await pgSession.execute<ReyloRows['groups.members']>(sql`
      SELECT group_members.user_id,
             users.email,
             group_members.added_at
      FROM public.group_members
      INNER JOIN public.users ON group_members.user_id = users.id
      WHERE group_members.group_id = ${groupId}
      ORDER BY users.email
    `).then(result => result.rows)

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
  sValidator('param', groupIdParamSchema, invalidGroupIdHook),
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
        const targetRbacAccess = await txPgSession.execute<ReyloRows['groups.targetRbacAccess']>(sql`
          SELECT role_bindings.id
          FROM public.role_bindings
          WHERE (role_bindings.principal_type = 'user' AND role_bindings.principal_id = ${targetUserId} AND role_bindings.org_id = ${group.org_id} AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()))
          LIMIT 1
        `).then(result => result.rows)

        if (!targetRbacAccess.length) {
          return { ok: false as const, response: c.json({ error: 'User is not a member of this org' }, 400) }
        }

        if (!(await canManageGroupRank(txPgSession, auth, groupId))) {
          return { ok: false as const, response: c.json({ error: 'Forbidden - Cannot manage a group with higher privileges than your own' }, 403) }
        }

        const [member] = await txPgSession.execute<ReyloRows['groups.member']>(sql`
          INSERT INTO public.group_members (group_id, user_id, added_by)
          VALUES (${groupId}, ${targetUserId}, ${userId})
          ON CONFLICT DO NOTHING
          RETURNING group_id, user_id, added_by, added_at
        `).then(result => result.rows)

        return { ok: true as const, data: member || { message: 'User already in group' } }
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
app.delete('/:group_id/members/:user_id', sValidator('param', groupMemberParamSchema, invalidGroupMemberParamHook), async (c) => {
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

      await txPgSession.execute(sql`
        DELETE FROM public.group_members
        WHERE (group_members.group_id = ${groupId} AND group_members.user_id = ${targetUserId})
      `)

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
