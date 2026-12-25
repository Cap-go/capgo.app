import type { Database } from '../src/types/database.types'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { decodeJwt } from 'jose'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Client } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { createClient } from './sql-data-client'
import {
  executeSQL,
  getSupabaseClient,
  POSTGRES_URL,
  SUPABASE_ANON_KEY,
  SUPABASE_BASE_URL,
} from './test-utils.ts'

const PASSWORD = 'transfer-acl-test-password'
const OVERRIDE_PERMISSION = 'channel.update_settings'
const RLS_DENIED = '42501'

const sourceOrgId = randomUUID()
const destinationOrgId = randomUUID()
const thirdOrgId = randomUUID()
const orgIds = [sourceOrgId, destinationOrgId]

interface TestUser {
  id: string
  client: ReturnType<typeof createUserClient>
  claims: Record<string, unknown>
}

function createUserClient() {
  return createClient<Database>(SUPABASE_BASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } })
}

const userIds: string[] = []

/** A real auth user, signed in with its password: its client sends that user's JWT. */
async function createSignedInUser(name: string): Promise<TestUser> {
  const email = `transfer-acl-${name}-${randomUUID()}@example.com`
  const { data, error } = await getSupabaseClient().auth.admin.createUser({ email, password: PASSWORD, email_confirm: true })
  if (error || !data.user)
    throw error ?? new Error('Test user was not created')
  const id = data.user.id
  userIds.push(id)
  await executeSQL('INSERT INTO public.users (id, email) VALUES ($1::uuid, $2) ON CONFLICT (id) DO NOTHING', [id, email])

  const client = createUserClient()
  const { data: signIn, error: signInError } = await client.auth.signInWithPassword({ email, password: PASSWORD })
  if (signInError || !signIn.session)
    throw signInError ?? new Error('Test user has no session')
  return { id, client, claims: decodeJwt(signIn.session.access_token) }
}

async function bindOrgRole(orgId: string, principalId: string, roleName: string, principalType = 'user', grantedBy = principalId) {
  const rows = await executeSQL(
    `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
     SELECT $4, $1::uuid, roles.id, public.rbac_scope_org(), $2::uuid, $5::uuid, 'App transfer ACL test', true
     FROM public.roles
     WHERE roles.name = $3 AND roles.scope_type = public.rbac_scope_org()
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [principalId, orgId, roleName, principalType, grantedBy],
  )
  return rows.length
}

async function createGroup(orgId: string, createdBy: string): Promise<string> {
  const [group] = await executeSQL<{ id: string }>(
    'INSERT INTO public.groups (org_id, name, created_by) VALUES ($1::uuid, $2, $3::uuid) RETURNING id',
    [orgId, `Transfer ACL ${randomUUID()}`, createdBy],
  )
  return group!.id
}

/** A second session with the user's JWT context, whose transaction the test keeps open. */
async function openUserTransaction(user: TestUser): Promise<Client> {
  const session = new Client({ connectionString: POSTGRES_URL })
  await session.connect()
  await session.query('BEGIN')
  await session.query(
    `SELECT set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`,
    [JSON.stringify(user.claims)],
  )
  return session
}

async function backendPid(session: Client): Promise<number> {
  return (await session.query<{ pid: number }>('SELECT pg_catalog.pg_backend_pid() AS pid')).rows[0]!.pid
}

/** Resolves once another backend waits on a lock held by `session`. */
async function waitUntilBlocking(pid: number, blocked: PromiseLike<unknown>) {
  const monitor = new Client({ connectionString: POSTGRES_URL })
  await monitor.connect()
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await monitor.query<{ waiting: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM pg_catalog.pg_stat_activity activity
           WHERE $1::int = ANY (pg_catalog.pg_blocking_pids(activity.pid))
         ) AS waiting`,
        [pid],
      )
      if (rows[0]?.waiting)
        return
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  finally {
    await monitor.end()
  }
  const early = await Promise.race([blocked, new Promise(resolve => setTimeout(resolve, 500, 'still pending'))])
  throw new Error(`The other session did not wait: ${JSON.stringify(early)}`)
}

describe('access writes on a transferred app', () => {
  let bothAdmin: TestUser
  let sourceAdmin: TestUser
  let dualMember: TestUser
  let thirdAdmin: TestUser
  let appReaderRoleId: string
  // The API key belongs to both orgs. A group belongs to one org, so there is one per org.
  let principals: Record<'apikey' | 'group', { source: string, destination: string }>

  let appId: string
  let appUuid: string
  let channelId: number

  beforeAll(async () => {
    bothAdmin = await createSignedInUser('both-admin')
    sourceAdmin = await createSignedInUser('source-admin')
    dualMember = await createSignedInUser('dual-member')
    thirdAdmin = await createSignedInUser('third-admin')

    for (const orgId of orgIds) {
      await executeSQL(
        'INSERT INTO public.orgs (id, created_by, management_email, name) VALUES ($1::uuid, $2::uuid, $3, $4)',
        [orgId, bothAdmin.id, `transfer-acl-${orgId}@example.com`, `Transfer ACL ${orgId}`],
      )
      await bindOrgRole(orgId, bothAdmin.id, 'org_super_admin')
      expect(await bindOrgRole(orgId, dualMember.id, 'org_member')).toBe(1)
    }
    expect(await bindOrgRole(sourceOrgId, sourceAdmin.id, 'org_super_admin')).toBe(1)

    const [apikey] = await executeSQL<{ rbac_id: string }>(
      'INSERT INTO public.apikeys (user_id, key, name) VALUES ($1::uuid, $2, $3) RETURNING rbac_id',
      [dualMember.id, randomUUID(), 'Transfer ACL key'],
    )
    const apikeyId = apikey!.rbac_id
    for (const orgId of orgIds)
      expect(await bindOrgRole(orgId, apikeyId, 'org_member', 'apikey', dualMember.id)).toBe(1)
    principals = {
      apikey: { source: apikeyId, destination: apikeyId },
      group: { source: await createGroup(sourceOrgId, sourceAdmin.id), destination: await createGroup(destinationOrgId, bothAdmin.id) },
    }

    // bothAdmin has no role in this org.
    await executeSQL(
      'INSERT INTO public.orgs (id, created_by, management_email, name) VALUES ($1::uuid, $2::uuid, $3, $4)',
      [thirdOrgId, thirdAdmin.id, `transfer-acl-${thirdOrgId}@example.com`, 'Transfer ACL third org'],
    )

    const [role] = await executeSQL<{ id: string }>(
      `SELECT id FROM public.roles WHERE name = public.rbac_role_app_reader() AND scope_type = public.rbac_scope_app()`,
    )
    appReaderRoleId = role!.id
  })

  // Transfers have a 32-day cooldown: every test moves its own app.
  beforeEach(async () => {
    appId = `com.transfer.acl.${randomUUID()}`
    const [app] = await executeSQL<{ id: string }>(
      `INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
       VALUES ($1, '', $2::uuid, 'Transfer ACL app', $3::uuid) RETURNING id`,
      [appId, bothAdmin.id, sourceOrgId],
    )
    appUuid = app!.id
    const [channel] = await executeSQL<{ id: string }>(
      `INSERT INTO public.channels (name, app_id, owner_org, created_by)
       VALUES ('transfer-acl', $1, $2::uuid, $3::uuid) RETURNING id`,
      [appId, sourceOrgId, bothAdmin.id],
    )
    channelId = Number(channel!.id)
  })

  afterAll(async () => {
    await executeSQL('DELETE FROM public.apps WHERE owner_org = ANY($1::uuid[])', [orgIds])
    await executeSQL('DELETE FROM public.orgs WHERE id = ANY($1::uuid[])', [[...orgIds, thirdOrgId]])
    await executeSQL('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [userIds])
    for (const id of userIds)
      await getSupabaseClient().auth.admin.deleteUser(id)
  })

  const overrideRow = () => ({
    principal_type: 'user',
    principal_id: dualMember.id,
    channel_id: channelId,
    permission_key: OVERRIDE_PERMISSION,
    is_allowed: true,
  })

  const bindingRow = () => ({
    principal_type: 'user',
    principal_id: dualMember.id,
    role_id: appReaderRoleId,
    scope_type: 'app',
    org_id: sourceOrgId,
    app_id: appUuid,
    granted_by: sourceAdmin.id,
    reason: 'Transfer ACL test write',
    is_direct: true,
  })

  const transfer = () => bothAdmin.client.rpc('transfer_app', { p_app_id: appId, p_new_org_id: destinationOrgId })

  async function overrides() {
    return executeSQL<{ is_allowed: boolean }>('SELECT is_allowed FROM public.channel_permission_overrides WHERE channel_id = $1', [channelId])
  }

  async function sourceBindings() {
    return executeSQL('SELECT id FROM public.role_bindings WHERE app_id = $1::uuid AND org_id = $2::uuid', [appUuid, sourceOrgId])
  }

  async function dualMemberCanUpdate(orgId: string): Promise<boolean> {
    const { data, error } = await dualMember.client.rpc('rbac_check_permission', {
      p_permission_key: OVERRIDE_PERMISSION,
      p_org_id: orgId,
      p_app_id: appId,
      p_channel_id: channelId,
    })
    if (error)
      throw error
    return data as boolean
  }

  /** A channel of another app, which stays in the source org. */
  async function createOtherChannel(): Promise<number> {
    const [channel] = await executeSQL<{ id: string }>(
      `WITH app AS (
         INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
         VALUES ($1, '', $2::uuid, 'Transfer ACL other app', $3::uuid) RETURNING app_id, owner_org
       )
       INSERT INTO public.channels (name, app_id, owner_org, created_by)
       SELECT 'transfer-acl-other', app.app_id, app.owner_org, $2::uuid FROM app RETURNING id`,
      [`${appId}.other`, bothAdmin.id, sourceOrgId],
    )
    return Number(channel!.id)
  }

  it('denies direct writes from the former org admin after a transfer', async () => {
    // Positive control: the same writes work while the source org owns the app.
    expect((await sourceAdmin.client.from('channel_permission_overrides').insert(overrideRow())).error).toBeNull()
    expect((await sourceAdmin.client.from('role_bindings').insert(bindingRow())).error).toBeNull()
    expect(await dualMemberCanUpdate(sourceOrgId)).toBe(true)

    expect((await transfer()).error).toBeNull()
    expect(await overrides()).toHaveLength(0)
    expect(await sourceBindings()).toHaveLength(0)
    expect(await dualMemberCanUpdate(destinationOrgId)).toBe(false)

    const overrideInsert = await sourceAdmin.client.from('channel_permission_overrides').insert(overrideRow())
    expect(overrideInsert.error?.code).toBe(RLS_DENIED)
    const bindingInsert = await sourceAdmin.client.from('role_bindings').insert(bindingRow())
    expect(bindingInsert.error?.code).toBe(RLS_DENIED)
    expect(await overrides()).toHaveLength(0)
    expect(await sourceBindings()).toHaveLength(0)

    // The new owner can write; the former admin can neither change nor remove that row.
    const denied = { ...overrideRow(), is_allowed: false }
    const upsert = await bothAdmin.client.from('channel_permission_overrides').upsert(denied, { onConflict: 'principal_type,principal_id,channel_id,permission_key' })
    expect(upsert.error).toBeNull()
    await sourceAdmin.client.from('channel_permission_overrides').update({ is_allowed: true }).eq('channel_id', channelId)
    await sourceAdmin.client.from('channel_permission_overrides').delete().eq('channel_id', channelId)
    expect(await overrides()).toEqual([{ is_allowed: false }])
  })

  it.each(['apikey', 'group'] as const)('denies direct writes for an %s principal from the former org admin after a transfer', async (type) => {
    const { source, destination } = principals[type]
    const override = (principalId: string) => ({ ...overrideRow(), principal_type: type, principal_id: principalId })
    const binding = (principalId: string) => ({ ...bindingRow(), principal_type: type, principal_id: principalId })

    // Positive control: the same writes work while the source org owns the app.
    expect((await sourceAdmin.client.from('channel_permission_overrides').insert(override(source))).error).toBeNull()
    expect((await sourceAdmin.client.from('role_bindings').insert(binding(source))).error).toBeNull()

    expect((await transfer()).error).toBeNull()
    expect(await overrides()).toHaveLength(0)
    expect(await sourceBindings()).toHaveLength(0)

    for (const principalId of new Set([source, destination])) {
      const overrideInsert = await sourceAdmin.client.from('channel_permission_overrides').insert(override(principalId))
      expect(overrideInsert.error?.code).toBe(RLS_DENIED)
      const bindingInsert = await sourceAdmin.client.from('role_bindings').insert(binding(principalId))
      expect(bindingInsert.error?.code).toBe(RLS_DENIED)
    }
    expect(await overrides()).toHaveLength(0)
    expect(await sourceBindings()).toHaveLength(0)

    // The new owner can write; the former admin can neither change nor remove those rows.
    expect((await bothAdmin.client.from('channel_permission_overrides').insert({ ...override(destination), is_allowed: false })).error).toBeNull()
    expect((await bothAdmin.client.from('role_bindings').insert({ ...binding(destination), org_id: destinationOrgId, granted_by: bothAdmin.id })).error).toBeNull()
    await sourceAdmin.client.from('channel_permission_overrides').update({ is_allowed: true }).eq('channel_id', channelId)
    await sourceAdmin.client.from('channel_permission_overrides').delete().eq('channel_id', channelId)
    await sourceAdmin.client.from('role_bindings').update({ reason: 'Changed by the former admin' }).eq('app_id', appUuid)
    await sourceAdmin.client.from('role_bindings').delete().eq('app_id', appUuid)
    expect(await overrides()).toEqual([{ is_allowed: false }])
    expect(await executeSQL('SELECT principal_type, principal_id, reason FROM public.role_bindings WHERE app_id = $1::uuid AND org_id = $2::uuid', [appUuid, destinationOrgId]))
      .toContainEqual({ principal_type: type, principal_id: destination, reason: bindingRow().reason })
  })

  it.each([
    ['channel_permission_overrides', 'user'],
    ['channel_permission_overrides', 'apikey'],
    ['channel_permission_overrides', 'group'],
    ['role_bindings', 'user'],
    ['role_bindings', 'apikey'],
    ['role_bindings', 'group'],
  ] as const)('rejects a %s insert for a principal of type %s that waited for the transfer', async (table, type) => {
    const principal = { principal_type: type, principal_id: type === 'user' ? dualMember.id : principals[type].source }
    const session = await openUserTransaction(bothAdmin)
    try {
      const pid = await backendPid(session)
      await session.query('SELECT public.transfer_app($1, $2::uuid)', [appId, destinationOrgId])

      // The write starts while the source org still owns the app for every other session.
      // .then() sends the request now: the builder is lazy.
      const write = (table === 'role_bindings'
        ? sourceAdmin.client.from('role_bindings').insert({ ...bindingRow(), ...principal })
        : sourceAdmin.client.from('channel_permission_overrides').insert({ ...overrideRow(), ...principal })).then(result => result)
      await waitUntilBlocking(pid, write)
      await session.query('COMMIT')

      expect((await write).error?.code).toBe(RLS_DENIED)
    }
    finally {
      await session.end()
    }

    expect(await overrides()).toHaveLength(0)
    expect(await sourceBindings()).toHaveLength(0)
    expect(await dualMemberCanUpdate(destinationOrgId)).toBe(false)
  })

  it('rejects an override moved to a channel of an app being transferred', async () => {
    const otherChannelId = await createOtherChannel()
    expect((await sourceAdmin.client.from('channel_permission_overrides').insert({ ...overrideRow(), channel_id: otherChannelId })).error).toBeNull()

    const session = await openUserTransaction(bothAdmin)
    try {
      const pid = await backendPid(session)
      await session.query('SELECT public.transfer_app($1, $2::uuid)', [appId, destinationOrgId])

      const move = sourceAdmin.client.from('channel_permission_overrides').update({ channel_id: channelId }).eq('channel_id', otherChannelId).then(result => result)
      await waitUntilBlocking(pid, move)
      await session.query('COMMIT')

      expect((await move).error?.code).toBe(RLS_DENIED)
    }
    finally {
      await session.end()
    }

    expect(await overrides()).toHaveLength(0)
    expect(await dualMemberCanUpdate(destinationOrgId)).toBe(false)
  })

  it.each(['delete', 'allow', 'move'] as const)('keeps a destination deny when a former org admin %s waited for the transfer', async (action) => {
    const otherChannelId = await createOtherChannel()
    expect((await sourceAdmin.client.from('channel_permission_overrides').insert({ ...overrideRow(), is_allowed: false })).error).toBeNull()

    const session = await openUserTransaction(bothAdmin)
    try {
      const pid = await backendPid(session)
      await session.query('SELECT public.transfer_app($1, $2::uuid)', [appId, destinationOrgId])
      // The kept deny's row is locked too, so a write that ignores the org lock also waits.
      const kept = await session.query('SELECT id FROM public.channel_permission_overrides WHERE channel_id = $1 FOR UPDATE', [channelId])
      expect(kept.rows).toHaveLength(1)

      // The write starts while the source org still owns the app for every other session.
      const table = sourceAdmin.client.from('channel_permission_overrides')
      const write = (action === 'delete'
        ? table.delete().eq('channel_id', channelId).select('id')
        : table.update(action === 'allow' ? { is_allowed: true } : { channel_id: otherChannelId }).eq('channel_id', channelId)).then(result => result)
      await waitUntilBlocking(pid, write)
      await session.query('COMMIT')

      // The former admin no longer matches the row: nothing is written, nothing fails.
      const { data, error } = await write
      expect(error).toBeNull()
      // The console tells a removed override from a kept one by the returned rows.
      if (action === 'delete')
        expect(data).toEqual([])
    }
    finally {
      await session.end()
    }

    expect(await overrides()).toEqual([{ is_allowed: false }])
    expect(await executeSQL('SELECT id FROM public.channel_permission_overrides WHERE channel_id = $1', [otherChannelId])).toHaveLength(0)
  })

  it('does not let an app admin choose or change created_at of an override', async () => {
    const chosen = new Date(Date.now() + 86_400_000).toISOString()
    const table = () => sourceAdmin.client.from('channel_permission_overrides')
    const onConflict = 'principal_type,principal_id,channel_id,permission_key'
    const stored = async () => (await executeSQL<{ is_allowed: boolean, date: string, recent: boolean }>(
      `SELECT is_allowed, created_at::text AS date, created_at BETWEEN now() - interval '1 minute' AND now() AS recent
       FROM public.channel_permission_overrides WHERE channel_id = $1`,
      [channelId],
    ))[0]!

    expect((await table().insert({ ...overrideRow(), created_at: chosen })).error).toBeNull()
    const inserted = await stored()
    expect(inserted).toMatchObject({ is_allowed: true, recent: true })

    expect((await table().update({ is_allowed: false, created_at: chosen }).eq('channel_id', channelId)).error).toBeNull()
    expect(await stored()).toEqual({ ...inserted, is_allowed: false })

    expect((await table().upsert({ ...overrideRow(), created_at: chosen }, { onConflict })).error).toBeNull()
    expect(await stored()).toEqual(inserted)

    // The console sends this one, without created_at.
    expect((await table().upsert({ ...overrideRow(), is_allowed: false }, { onConflict })).error).toBeNull()
    expect(await stored()).toEqual({ ...inserted, is_allowed: false })
  })

  it('lets an app admin delete overrides, including one of a principal outside the org', async () => {
    expect((await sourceAdmin.client.from('channel_permission_overrides').insert(overrideRow())).error).toBeNull()
    // Clients cannot write this row: it stands for one saved before the principal check.
    await executeSQL(
      `INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
       VALUES ('user', $1::uuid, $2, $3, true)`,
      [thirdAdmin.id, channelId, OVERRIDE_PERMISSION],
    )
    expect(await overrides()).toHaveLength(2)

    // A member without the permission deletes nothing.
    await dualMember.client.from('channel_permission_overrides').delete().eq('channel_id', channelId)
    expect(await overrides()).toHaveLength(2)

    const deleted = await sourceAdmin.client.from('channel_permission_overrides').delete().eq('channel_id', channelId).select('id')
    expect(deleted.error).toBeNull()
    expect(deleted.data).toHaveLength(2)
    expect(await overrides()).toHaveLength(0)
  })

  it('rejects an override write when its caller loses access while it waits', async () => {
    const demotedAdmin = await createSignedInUser('demoted-admin')
    expect(await bindOrgRole(sourceOrgId, demotedAdmin.id, 'org_super_admin')).toBe(1)

    const session = new Client({ connectionString: POSTGRES_URL })
    await session.connect()
    try {
      const pid = await backendPid(session)
      await session.query('BEGIN')
      await session.query('DELETE FROM public.role_bindings WHERE org_id = $1::uuid AND principal_id = $2::uuid', [sourceOrgId, demotedAdmin.id])

      const write = demotedAdmin.client.from('channel_permission_overrides').insert(overrideRow()).then(result => result)
      await waitUntilBlocking(pid, write)
      await session.query('COMMIT')

      expect((await write).error?.code).toBe(RLS_DENIED)
    }
    finally {
      await session.end()
    }

    expect(await overrides()).toHaveLength(0)
  })

  it('deletes writes that commit while the transfer waits for them', async () => {
    const session = await openUserTransaction(sourceAdmin)
    try {
      const pid = await backendPid(session)
      const override = overrideRow()
      await session.query(
        `INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
         VALUES ($1, $2::uuid, $3, $4, $5)`,
        [override.principal_type, override.principal_id, override.channel_id, override.permission_key, override.is_allowed],
      )
      const binding = bindingRow()
      await session.query(
        `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
         VALUES ($1, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, $7::uuid, $8, $9)`,
        [binding.principal_type, binding.principal_id, binding.role_id, binding.scope_type, binding.org_id, binding.app_id, binding.granted_by, binding.reason, binding.is_direct],
      )

      const transferring = transfer().then(result => result)
      await waitUntilBlocking(pid, transferring)
      await session.query('COMMIT')
      expect((await transferring).error).toBeNull()
    }
    finally {
      await session.end()
    }

    expect(await overrides()).toHaveLength(0)
    expect(await sourceBindings()).toHaveLength(0)
    expect(await dualMemberCanUpdate(destinationOrgId)).toBe(false)
  })

  it.each([
    '20261224210000_backfill_stale_channel_permission_overrides.sql',
    '20261224230000_repeat_stale_transfer_acl_backfill.sql',
  ])('keeps a destination deny when %s runs during a transfer', async (migration) => {
    const backfill = readFileSync(new URL(`../backend/migrations/${migration}`, import.meta.url), 'utf8')
    // Only the destination org knows this principal: judged by the former owner, its deny looks stale.
    const destinationMember = await createSignedInUser('destination-member')
    expect(await bindOrgRole(destinationOrgId, destinationMember.id, 'org_member')).toBe(1)
    // The backfill covers apps with an earlier transfer. This one has no stale role binding.
    await executeSQL(
      `UPDATE public.apps
       SET transfer_history = ARRAY[jsonb_build_object('transferred_at', '2020-01-01T00:00:00Z', 'transferred_from', $2::text, 'transferred_to', $3::text)]
       WHERE app_id = $1`,
      [appId, destinationOrgId, sourceOrgId],
    )
    // thirdAdmin is in neither org: its deny is the one the backfill has to remove.
    const otherChannelId = await createOtherChannel()
    await executeSQL(
      `UPDATE public.apps SET transfer_history = (SELECT transfer_history FROM public.apps WHERE app_id = $1) WHERE app_id = $2`,
      [appId, `${appId}.other`],
    )
    await executeSQL(
      `INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
       VALUES ('user', $1::uuid, $2, $5, false), ('user', $3::uuid, $4, $5, false)`,
      [destinationMember.id, channelId, thirdAdmin.id, otherChannelId, OVERRIDE_PERMISSION],
    )

    const session = await openUserTransaction(bothAdmin)
    const migrating = new Client({ connectionString: POSTGRES_URL })
    try {
      await migrating.connect()
      const pid = await backendPid(session)
      await session.query('SELECT public.transfer_app($1, $2::uuid)', [appId, destinationOrgId])

      await migrating.query('BEGIN')
      const cleanup = migrating.query(backfill).then(() => null, (error: unknown) => error)
      await waitUntilBlocking(pid, cleanup)
      await session.query('COMMIT')
      expect(await cleanup).toBeNull()

      // Read inside the backfill transaction, which is rolled back: it covers every app of the database.
      const { rows } = await migrating.query<{ principal_id: string }>(
        'SELECT principal_id FROM public.channel_permission_overrides WHERE channel_id IN ($1, $2)',
        [channelId, otherChannelId],
      )
      expect(rows).toEqual([{ principal_id: destinationMember.id }])
    }
    finally {
      await migrating.end()
      await session.end()
    }
  })

  it('does not move an app recreated under the same app_id while the transfer waited', async () => {
    const session = new Client({ connectionString: POSTGRES_URL })
    await session.connect()
    // Every column of the replacement and of its access rows.
    const stateQuery = `SELECT
        (SELECT to_jsonb(apps) FROM public.apps WHERE app_id = $1) AS app,
        (SELECT jsonb_agg(to_jsonb(channels) ORDER BY channels.id) FROM public.channels WHERE app_id = $1) AS channels,
        (SELECT jsonb_agg(to_jsonb(overrides) ORDER BY overrides.id) FROM public.channel_permission_overrides AS overrides
          INNER JOIN public.channels ON channels.id = overrides.channel_id WHERE channels.app_id = $1) AS overrides,
        (SELECT jsonb_agg(to_jsonb(bindings) ORDER BY bindings.id) FROM public.role_bindings AS bindings
          INNER JOIN public.apps ON apps.id = bindings.app_id WHERE apps.app_id = $1) AS bindings`
    let recreated: { app: { id: string, owner_org: string }, channels: unknown[], overrides: unknown[], bindings: unknown[] }
    try {
      const pid = await backendPid(session)
      await session.query('BEGIN')
      await session.query('SELECT public.lock_rbac_orgs($1::uuid)', [sourceOrgId])

      // The transfer has read the first app and waits for the org lock.
      const transferring = transfer().then(result => result)
      await waitUntilBlocking(pid, transferring)

      await session.query('DELETE FROM public.apps WHERE app_id = $1', [appId])
      await session.query(
        `INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
         VALUES ($1, '', $2::uuid, 'Transfer ACL recreated app', $3::uuid)`,
        [appId, bothAdmin.id, sourceOrgId],
      )
      await session.query(
        `WITH channel AS (
           INSERT INTO public.channels (name, app_id, owner_org, created_by)
           VALUES ('transfer-acl-allow', $1, $2::uuid, $3::uuid), ('transfer-acl-deny', $1, $2::uuid, $3::uuid)
           RETURNING id, name
         )
         INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
         SELECT 'user', $4::uuid, channel.id, $5, channel.name = 'transfer-acl-allow' FROM channel`,
        [appId, sourceOrgId, bothAdmin.id, dualMember.id, OVERRIDE_PERMISSION],
      )
      await session.query(
        `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
         SELECT 'user', $1::uuid, $2::uuid, 'app', $3::uuid, apps.id, $4::uuid, 'Transfer ACL recreated app', true
         FROM public.apps WHERE app_id = $5`,
        [dualMember.id, appReaderRoleId, sourceOrgId, sourceAdmin.id, appId],
      )
      recreated = (await session.query<typeof recreated>(stateQuery, [appId])).rows[0]!
      await session.query('COMMIT')

      expect((await transferring).error?.message).toBe('Unable to process transfer request.')
    }
    finally {
      await session.end()
    }

    expect(recreated.app.id).not.toBe(appUuid)
    expect(recreated.app.owner_org).toBe(sourceOrgId)
    expect(recreated.overrides).toHaveLength(2)
    expect(recreated.bindings).toHaveLength(1)
    expect((await executeSQL(stateQuery, [appId]))[0]).toEqual(recreated)

    // The caller may still transfer the new app with a new request.
    expect((await transfer()).error).toBeNull()
  })

  it('removes leftover bindings of a third org without its role or its lock', async () => {
    await executeSQL(
      `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
       VALUES ('user', $1::uuid, $2::uuid, 'app', $3::uuid, $4::uuid, $1::uuid, 'Transfer ACL leftover', true)`,
      [thirdAdmin.id, appReaderRoleId, thirdOrgId, appUuid],
    )

    const holder = new Client({ connectionString: POSTGRES_URL })
    await holder.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT public.lock_rbac_orgs($1::uuid)', [thirdOrgId])

      const session = await openUserTransaction(bothAdmin)
      try {
        await session.query(`SET LOCAL lock_timeout = '3s'`)
        await session.query('SELECT public.transfer_app($1, $2::uuid)', [appId, destinationOrgId])
        await session.query('COMMIT')
      }
      finally {
        await session.end()
      }
    }
    finally {
      await holder.end()
    }

    expect(await executeSQL('SELECT owner_org FROM public.apps WHERE app_id = $1', [appId])).toEqual([{ owner_org: destinationOrgId }])
    expect(await executeSQL('SELECT id FROM public.role_bindings WHERE app_id = $1::uuid AND org_id = $2::uuid', [appUuid, thirdOrgId])).toHaveLength(0)
  })

  it('transfers through the API when a third org still has a binding on the app', async () => {
    await executeSQL(
      `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
       VALUES ('user', $1::uuid, $2::uuid, 'app', $3::uuid, $4::uuid, $1::uuid, 'Transfer ACL leftover', true)`,
      [thirdAdmin.id, appReaderRoleId, thirdOrgId, appUuid],
    )

    expect((await transfer()).error).toBeNull()
    expect(await executeSQL('SELECT id FROM public.role_bindings WHERE app_id = $1::uuid AND org_id = $2::uuid', [appUuid, thirdOrgId])).toHaveLength(0)
  })
})
