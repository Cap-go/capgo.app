import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import {
  BASE_URL,
  executeSQL,
  getAuthHeadersForCredentials,
  getPostgresClient,
  getSupabaseClient,
  POSTGRES_URL,
  USER_PASSWORD,
} from './test-utils.ts'

const TEST_ID = randomUUID()
const SHORT_ID = TEST_ID.slice(0, 8)
const DAY_MS = 24 * 3600 * 1000
const ORG_ID = randomUUID()
const SECOND_ORG_ID = randomUUID()
const APP_UUID = randomUUID()
const PUBLIC_APP_ID = `com.apikey.expiry.${TEST_ID}`
const CONTAINMENT_MESSAGE = 'Cannot assign a role whose permissions exceed your own'
// Test-only roles that carry app.transfer, which org_admin does not hold.
// Their rank is 0, so only the permission containment check can refuse them.
const CUSTOM_APP_ROLE = `test_expiry_app_${SHORT_ID}`
const CUSTOM_CHANNEL_ROLE = `test_expiry_channel_${SHORT_ID}`

interface KeyBinding {
  role: string
  scope?: 'org' | 'app' | 'channel'
  orgId?: string
  expiresAt?: Date
}

interface SeededKey {
  id: number
  plainKey: string
}

type RunSql = (sql: string, params: unknown[]) => Promise<unknown>
type UserName = 'owner' | 'admin' | 'member'
const users = {} as Record<UserName, { id: string, email: string, headers: Record<string, string> }>
let channelRbacId: string

const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS)

async function createUser(name: UserName) {
  const email = `apikey-expiry-${name}-${TEST_ID}@capgo.app`
  const supabase = getSupabaseClient()
  const { data, error } = await supabase.auth.admin.createUser({ email, password: USER_PASSWORD, email_confirm: true })
  if (error || !data.user)
    throw error ?? new Error(`Failed to create ${name}`)
  users[name] = { id: data.user.id, email, headers: {} }
  const { error: userError } = await supabase.from('users').insert({ id: data.user.id, email })
  if (userError)
    throw userError
}

async function setOrgRole(name: UserName, orgId: string, role: string, run: RunSql = executeSQL) {
  await run(
    `DELETE FROM public.role_bindings
     WHERE principal_type = 'user' AND principal_id = $1::uuid AND org_id = $2::uuid AND scope_type = 'org'`,
    [users[name].id, orgId],
  )
  await run(
    `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
     SELECT 'user', $1::uuid, id, 'org', $2::uuid, $1::uuid, 'apikey expiry test', true
     FROM public.roles WHERE name = $3 AND scope_type = 'org'`,
    [users[name].id, orgId, role],
  )
}

/** Seeds a key directly, as left behind when its owner's own role changed later. */
async function seedKey(owner: UserName, bindings: KeyBinding[], expiresAt: Date | null): Promise<SeededKey> {
  const plainKey = randomUUID()
  const [key] = await executeSQL<{ id: string, rbac_id: string }>(
    `INSERT INTO public.apikeys (user_id, key, name, expires_at)
     VALUES ($1::uuid, $2, $3, $4) RETURNING id, rbac_id`,
    [users[owner].id, plainKey, `expiry-${SHORT_ID}`, expiresAt],
  )
  for (const { role, scope = 'org', orgId = ORG_ID, expiresAt: bindingExpiresAt } of bindings) {
    const inserted = await executeSQL(
      `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct, expires_at)
       SELECT 'apikey', $1::uuid, id, scope_type, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'apikey expiry test', true, $6::timestamptz
       FROM public.roles WHERE name = $7 AND scope_type = $8
       RETURNING id`,
      [key.rbac_id, orgId, scope === 'org' ? null : APP_UUID, scope === 'channel' ? channelRbacId : null, users[owner].id, bindingExpiresAt ?? null, role, scope],
    )
    expect(inserted).toHaveLength(1)
  }
  return { id: Number(key.id), plainKey }
}

/**
 * Runs hold in an open transaction, sends the update, and commits once the
 * update waits for a lock of that transaction, or has answered without waiting
 * (and beforeCommit is done).
 */
async function whileUpdateWaits(
  hold: (run: RunSql) => Promise<unknown>,
  update: () => Promise<Response>,
  beforeCommit: (run: RunSql) => Promise<unknown> = async () => {},
) {
  const pool = new Pool({ connectionString: POSTGRES_URL, max: 1 })
  const client = await pool.connect()
  let pending: Promise<Response> | undefined
  try {
    await client.query('BEGIN')
    const { rows: [{ pid }] } = await client.query('SELECT pg_backend_pid() AS pid')
    const run: RunSql = (sql, params) => client.query(sql, params)
    await hold(run)
    let settled = false
    pending = update().finally(() => {
      settled = true
    })
    await expect.poll(async () => settled || await isBlocking(pid), { timeout: 10_000, interval: 50 }).toBe(true)
    await beforeCommit(run)
    await client.query('COMMIT')
    return await pending
  }
  finally {
    client.release(true)
    await pool.end()
    // After an error the update goes on without the transaction: let it finish.
    await pending?.catch(() => {})
  }
}

/** Runs request while a transaction holds the lock of the key, and fails if it has to wait for that lock. */
async function whileKeyLockIsHeld(key: SeededKey, request: () => Promise<Response>) {
  const pool = new Pool({ connectionString: POSTGRES_URL, max: 1 })
  const client = await pool.connect()
  let pending: Promise<Response> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await client.query('BEGIN')
    await client.query('SELECT public.lock_rbac_apikey_principal(rbac_id) FROM public.apikeys WHERE id = $1', [key.id])
    pending = request()
    return await Promise.race([
      pending,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('The request waited for the lock of the key')), 8000)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
    client.release(true)
    await pool.end()
    await pending?.catch(() => {})
  }
}

/**
 * Runs a scenario where a request and a transaction of the test wait for each
 * other. Postgres stops either of them. When it stops the one of the test, the
 * request was not refused and the scenario starts again.
 */
async function untilPostgresStopsTheRequest(scenario: () => Promise<void>) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await scenario()
    }
    catch (error) {
      if ((error as { code?: string }).code !== '40P01' || attempt === 5)
        throw error
    }
  }
}

async function isBlocking(pid: number) {
  const [row] = await executeSQL<{ waiting: number }>(
    'SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))',
    [pid],
  )
  return row.waiting > 0
}

const holdOrgLock = (run: RunSql) => run('SELECT public.lock_rbac_orgs($1::uuid)', [ORG_ID])

/**
 * Lets rows expire just after the update started waiting, whatever the speed of
 * the request: the new expiry is later than the start of its transaction and is
 * over when it gets the lock.
 */
const expireMeanwhile = (table: 'role_bindings' | 'apikeys', where: string, params: unknown[]) => async (run: RunSql) => {
  await run(`UPDATE public.${table} SET expires_at = clock_timestamp() + interval '100 ms' WHERE ${where}`, params)
  await run('SELECT pg_sleep(0.2)', [])
}

const expireOrgRoleMeanwhile = (name: UserName) => expireMeanwhile(
  'role_bindings',
  `principal_type = 'user' AND principal_id = $1::uuid AND org_id = $2::uuid`,
  [users[name].id, ORG_ID],
)

const expireKeyBindingsMeanwhile = (key: SeededKey) => expireMeanwhile(
  'role_bindings',
  `principal_type = 'apikey' AND principal_id = (SELECT rbac_id FROM public.apikeys WHERE id = $1)`,
  [key.id],
)

async function keyBindings(key: SeededKey) {
  return await executeSQL(
    `SELECT roles.name, role_bindings.org_id FROM public.role_bindings
     JOIN public.apikeys ON apikeys.rbac_id = role_bindings.principal_id
     JOIN public.roles ON roles.id = role_bindings.role_id
     WHERE apikeys.id = $1 AND role_bindings.principal_type = 'apikey'
     ORDER BY roles.name`,
    [key.id],
  )
}

/** One body per update path. All of them extend the expiry. */
const UPDATE_PATHS: [string, Record<string, unknown>][] = [
  ['expires_at', {}],
  ['global_permissions', { global_permissions: [] }],
  ['bindings', { bindings: [{ role_name: 'org_member', scope_type: 'org', org_id: ORG_ID }] }],
]

const ADD_ORG_ADMIN_BINDING = `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
  SELECT 'apikey', apikeys.rbac_id, roles.id, 'org', $2::uuid, apikeys.user_id, 'apikey expiry test', true
  FROM public.apikeys, public.roles
  WHERE apikeys.id = $1 AND roles.name = 'org_admin' AND roles.scope_type = 'org'`

async function keyState(key: SeededKey) {
  const [row] = await executeSQL<{ name: string, key: string, expires_at: Date | string | null }>(
    'SELECT name, key, expires_at FROM public.apikeys WHERE id = $1',
    [key.id],
  )
  return { name: row.name, key: row.key, expiresAt: row.expires_at ? new Date(row.expires_at).getTime() : null }
}

function putKey(key: SeededKey, headers: Record<string, string>, body: Record<string, unknown>) {
  return fetch(`${BASE_URL}/apikey/${key.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function expectRefused(key: SeededKey, headers: Record<string, string>, body: Record<string, unknown>, expected: Record<string, unknown> = { error: 'binding_failed' }) {
  const before = await keyState(key)
  const response = await putKey(key, headers, body)
  expect(response.status).toBe(403)
  await expect(response.json()).resolves.toMatchObject(expected)
  expect(await keyState(key)).toEqual(before)
}

async function expectUpdated(key: SeededKey, headers: Record<string, string>, body: { expires_at: string | null } & Record<string, unknown>) {
  const response = await putKey(key, headers, body)
  const data = await response.json() as { id: number, expires_at: string | null, is_hashed_key: boolean }
  expect(response.status, JSON.stringify(data)).toBe(200)
  const expected = body.expires_at === null ? null : new Date(body.expires_at).getTime()
  expect(data.id).toBe(key.id)
  expect(data.expires_at === null ? null : new Date(data.expires_at).getTime()).toBe(expected)
  expect((await keyState(key)).expiresAt).toBe(expected)
}

beforeAll(async () => {
  await Promise.all((['owner', 'admin', 'member'] as const).map(createUser))
  const supabase = getSupabaseClient()
  for (const orgId of [ORG_ID, SECOND_ORG_ID]) {
    const { error } = await supabase.from('orgs').insert({
      id: orgId,
      created_by: users.owner.id,
      name: `API key expiry org ${orgId}`,
      management_email: users.owner.email,
    })
    if (error)
      throw error
    await setOrgRole('admin', orgId, orgId === ORG_ID ? 'org_admin' : 'org_member')
    await setOrgRole('member', orgId, 'org_member')
  }

  await executeSQL(
    `WITH new_roles AS (
       INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable)
       VALUES ($1, 'app', 'expiry test only', 0, true), ($2, 'channel', 'expiry test only', 0, true)
       RETURNING id
     )
     INSERT INTO public.role_permissions (role_id, permission_id)
     SELECT new_roles.id, permissions.id
     FROM new_roles JOIN public.permissions ON permissions.key = 'app.transfer'`,
    [CUSTOM_APP_ROLE, CUSTOM_CHANNEL_ROLE],
  )

  const { error: appError } = await supabase.from('apps').insert({
    id: APP_UUID,
    app_id: PUBLIC_APP_ID,
    owner_org: ORG_ID,
    icon_url: 'apikey-expiry-test-icon',
    name: `Expiry App ${TEST_ID}`,
    user_id: users.owner.id,
  })
  if (appError)
    throw appError
  const versionName = `1.0.0-${SHORT_ID}`
  const { data: version, error: versionError } = await supabase.from('app_versions').insert({
    app_id: PUBLIC_APP_ID,
    name: versionName,
    owner_org: ORG_ID,
    user_id: users.owner.id,
    checksum: `checksum-${TEST_ID}`,
    storage_provider: 'r2',
    r2_path: `orgs/${ORG_ID}/apps/${PUBLIC_APP_ID}/${versionName}.zip`,
    deleted: false,
  }).select('id').single()
  if (versionError)
    throw versionError
  const { data: channel, error: channelError } = await supabase.from('channels').insert({
    app_id: PUBLIC_APP_ID,
    name: `expiry-${SHORT_ID}`,
    version: version.id,
    owner_org: ORG_ID,
    created_by: users.owner.id,
    public: false,
    allow_emulator: false,
  }).select('rbac_id').single()
  if (channelError)
    throw channelError
  channelRbacId = channel.rbac_id

  for (const user of Object.values(users))
    user.headers = await getAuthHeadersForCredentials(user.email, USER_PASSWORD)
})

afterAll(async () => {
  const userIds = Object.values(users).map(user => user.id)
  const supabase = getSupabaseClient()
  await executeSQL('DELETE FROM public.apikeys WHERE user_id = ANY($1::uuid[])', [userIds])
  await supabase.from('channels').delete().eq('app_id', PUBLIC_APP_ID)
  await supabase.from('app_versions').delete().eq('app_id', PUBLIC_APP_ID)
  await supabase.from('apps').delete().eq('app_id', PUBLIC_APP_ID)
  await supabase.from('orgs').delete().in('id', [ORG_ID, SECOND_ORG_ID])
  await executeSQL('DELETE FROM public.roles WHERE name = ANY($1::text[])', [[CUSTOM_APP_ROLE, CUSTOM_CHANNEL_ROLE]])
  for (const userId of userIds)
    await supabase.auth.admin.deleteUser(userId)
  await (await getPostgresClient()).end()
})

describe('PUT /apikey/:id keeps expiry updates consistent with the caller permissions', () => {
  describe('caller who no longer holds the key role', () => {
    it.each([
      ['extend', 7, () => ({ expires_at: daysFromNow(30).toISOString() })],
      ['clear the expiry of', 7, () => ({ expires_at: null })],
      ['renew an expired', -1, () => ({ expires_at: daysFromNow(30).toISOString() })],
      ['clear the expiry of an expired', -1, () => ({ expires_at: null })],
      ['rename and extend together', 7, () => ({ name: 'renamed', expires_at: daysFromNow(30).toISOString() })],
      ['regenerate and extend together', 7, () => ({ regenerate: true, expires_at: daysFromNow(30).toISOString() })],
    ])('org_member cannot %s org_admin or app_developer key', async (_label, currentDays, body) => {
      const adminKey = await seedKey('member', [{ role: 'org_admin' }], daysFromNow(currentDays))
      const appKey = await seedKey('member', [{ role: 'app_developer', scope: 'app' }], daysFromNow(currentDays))
      await expectRefused(adminKey, users.member.headers, body(), 'regenerate' in body() ? {} : { error: 'binding_failed' })
      await expectRefused(appKey, users.member.headers, body())
    })

    it('org_member cannot extend through global_permissions', async () => {
      const key = await seedKey('member', [{ role: 'org_admin' }], daysFromNow(7))
      await expectRefused(key, users.member.headers, { global_permissions: [], expires_at: daysFromNow(30).toISOString() }, { error: 'forbidden_binding' })
    })

    it.each([
      ['a later expiry', () => daysFromNow(30).toISOString()],
      ['no expiry', () => null],
    ])('org_admin cannot set %s through global_permissions on an org_billing_admin key', async (_label, expiresAt) => {
      const key = await seedKey('admin', [{ role: 'org_billing_admin' }], daysFromNow(7))
      await expectRefused(key, users.admin.headers, { global_permissions: [], expires_at: expiresAt() }, { error: 'binding_failed', message: CONTAINMENT_MESSAGE })
    })

    it('follows a role change made while the update waits for the org lock', async () => {
      await setOrgRole('member', ORG_ID, 'org_admin')
      const key = await seedKey('member', [{ role: 'org_admin' }], daysFromNow(7))
      await expectUpdated(key, users.member.headers, { expires_at: daysFromNow(14).toISOString() })
      const before = await keyState(key)

      try {
        const response = await whileUpdateWaits(
          async (run) => {
            await holdOrgLock(run)
            await setOrgRole('member', ORG_ID, 'org_member', run)
          },
          () => putKey(key, users.member.headers, { expires_at: daysFromNow(30).toISOString() }),
        )
        expect(response.status).toBe(403)
      }
      finally {
        await setOrgRole('member', ORG_ID, 'org_member')
      }
      expect(await keyState(key)).toEqual(before)
    })
  })

  describe('every binding of the key is checked', () => {
    it.each<[string, KeyBinding[]]>([
      ['a custom app role', [{ role: CUSTOM_APP_ROLE, scope: 'app' }]],
      ['a custom channel role', [{ role: CUSTOM_CHANNEL_ROLE, scope: 'channel' }]],
      ['one custom role among roles the caller holds', [{ role: 'org_member' }, { role: 'channel_developer', scope: 'channel' }, { role: CUSTOM_APP_ROLE, scope: 'app' }]],
      ['a time-limited binding that is still active', [{ role: 'org_billing_admin', expiresAt: daysFromNow(3) }]],
    ])('org_admin cannot extend a key with %s', async (_label, bindings) => {
      const key = await seedKey('admin', bindings, daysFromNow(7))
      await expectRefused(key, users.admin.headers, { expires_at: daysFromNow(30).toISOString() }, { error: 'binding_failed', message: CONTAINMENT_MESSAGE })
    })

    it('org_admin of one org cannot extend a key that is also org_admin of another org', async () => {
      const key = await seedKey('admin', [{ role: 'org_admin' }, { role: 'org_admin', orgId: SECOND_ORG_ID }], daysFromNow(7))
      await expectRefused(key, users.admin.headers, { expires_at: null })
    })

    it.each<[string, KeyBinding[]]>([
      ['org, app and channel bindings', [{ role: 'org_admin' }, { role: 'app_developer', scope: 'app' }, { role: 'channel_developer', scope: 'channel' }]],
      ['bindings in two orgs', [{ role: 'org_admin' }, { role: 'org_member', orgId: SECOND_ORG_ID }]],
      ['no bindings', []],
      ['an expired binding, which grants nothing', [{ role: 'org_billing_admin', expiresAt: daysFromNow(-1) }]],
    ])('org_admin can extend, clear and renew a key with %s', async (_label, bindings) => {
      const key = await seedKey('admin', bindings, daysFromNow(7))
      await expectUpdated(key, users.admin.headers, { expires_at: daysFromNow(30).toISOString() })
      await expectUpdated(key, users.admin.headers, { expires_at: null })
      const expiredKey = await seedKey('admin', bindings, daysFromNow(-1))
      await expectUpdated(expiredKey, users.admin.headers, { name: 'renewed', expires_at: daysFromNow(30).toISOString() })
      expect((await keyState(expiredKey)).name).toBe('renewed')
    })

    it('org_super_admin can clear the expiry of its own role key, and extend an org_billing_admin key through global_permissions', async () => {
      const billingKey = await seedKey('owner', [{ role: 'org_billing_admin' }], daysFromNow(7))
      await expectUpdated(billingKey, users.owner.headers, { global_permissions: [], expires_at: daysFromNow(30).toISOString() })
      const adminKey = await seedKey('owner', [{ role: 'org_super_admin' }], daysFromNow(7))
      await expectUpdated(adminKey, users.owner.headers, { expires_at: null })
    })
  })

  describe('bindings that change around the update', () => {
    it.each(UPDATE_PATHS)('a binding added in another org while the %s update waits is kept and asks for a retry', async (_label, fields) => {
      const key = await seedKey('admin', [{ role: 'org_member' }], daysFromNow(7))
      const before = await keyState(key)
      const body = { ...fields, expires_at: daysFromNow(30).toISOString() }
      const response = await whileUpdateWaits(
        holdOrgLock,
        () => putKey(key, users.admin.headers, body),
        () => executeSQL(ADD_ORG_ADMIN_BINDING, [key.id, SECOND_ORG_ID]),
      )
      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
      // The retry sees the new org, where the caller cannot manage roles.
      expect((await putKey(key, users.admin.headers, body)).status).toBe(403)
      expect(await keyState(key)).toEqual(before)
      expect(await keyBindings(key)).toEqual([{ name: 'org_admin', org_id: SECOND_ORG_ID }, { name: 'org_member', org_id: ORG_ID }])
    })

    it('a retry replaces a binding added in another org where the caller can manage roles', async () => {
      const key = await seedKey('owner', [{ role: 'org_member' }], daysFromNow(7))
      const body = Object.assign({ expires_at: daysFromNow(30).toISOString() }, UPDATE_PATHS[2][1])
      const response = await whileUpdateWaits(
        holdOrgLock,
        () => putKey(key, users.owner.headers, body),
        () => executeSQL(ADD_ORG_ADMIN_BINDING, [key.id, SECOND_ORG_ID]),
      )
      expect(response.status).toBe(409)
      expect((await putKey(key, users.owner.headers, body)).status).toBe(200)
      expect(await keyBindings(key)).toEqual([{ name: 'org_member', org_id: ORG_ID }])
    })

    it.each(UPDATE_PATHS)('the %s update does not wait for a binding write in progress', async (_label, fields) => {
      const key = await seedKey('admin', [{ role: 'org_member' }], daysFromNow(7))
      const before = await keyState(key)
      const response = await whileKeyLockIsHeld(
        key,
        () => putKey(key, users.admin.headers, { ...fields, expires_at: daysFromNow(30).toISOString() }),
      )
      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
      expect(await keyState(key)).toEqual(before)
    })

    it.each(UPDATE_PATHS)('the %s update asks for a retry when it and another transaction wait for each other', async (_label, fields) => {
      await untilPostgresStopsTheRequest(async () => {
        const key = await seedKey('admin', [{ role: 'org_member' }], daysFromNow(7))
        const before = await keyState(key)
        // Key deletion locks the key row first and the orgs of its bindings second.
        const response = await whileUpdateWaits(
          run => run('SELECT id FROM public.apikeys WHERE id = $1 FOR UPDATE', [key.id]),
          () => putKey(key, users.admin.headers, { ...fields, expires_at: daysFromNow(30).toISOString() }),
          holdOrgLock,
        )
        expect(response.status).toBe(409)
        await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
        expect(await keyState(key)).toEqual(before)
      })
    })

    it.each(UPDATE_PATHS)('the %s update stops counting a role of the session user that expires while it waits', async (_label, fields) => {
      const key = await seedKey('member', [{ role: 'org_admin' }], daysFromNow(7))
      const before = await keyState(key)
      const body = { ...fields, expires_at: daysFromNow(30).toISOString() }
      try {
        await setOrgRole('member', ORG_ID, 'org_admin')
        const response = await whileUpdateWaits(
          holdOrgLock,
          () => putKey(key, users.member.headers, body),
          expireOrgRoleMeanwhile('member'),
        )
        expect(response.status).toBe(409)
        await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
        expect((await putKey(key, users.member.headers, body)).status).toBe(403)
      }
      finally {
        await setOrgRole('member', ORG_ID, 'org_member')
      }
      expect(await keyState(key)).toEqual(before)
      expect(await keyBindings(key)).toEqual([{ name: 'org_admin', org_id: ORG_ID }])
    })

    it.each<[string, (caller: SeededKey) => (run: RunSql) => Promise<unknown>]>([
      ['a role of the calling API key', expireKeyBindingsMeanwhile],
      ['the calling API key', caller => expireMeanwhile('apikeys', 'id = $1', [caller.id])],
    ])('stops counting %s that expires while the update waits', async (_label, expireCaller) => {
      const key = await seedKey('owner', [{ role: 'org_admin' }], daysFromNow(7))
      const before = await keyState(key)
      const caller = await seedKey('owner', [{ role: 'org_admin' }], null)
      const update = () => putKey(key, { capgkey: caller.plainKey }, { expires_at: daysFromNow(30).toISOString() })
      const response = await whileUpdateWaits(holdOrgLock, update, expireCaller(caller))
      expect(response.status).toBe(409)
      expect([401, 403]).toContain((await update()).status)
      expect(await keyState(key)).toEqual(before)
    })

    it('stops counting the org membership of the key owner that expires while an API key caller waits', async () => {
      // The calling key keeps its own role, so only the membership of the owner changes.
      const caller = await seedKey('member', [{ role: 'org_admin' }], null)
      const key = await seedKey('member', [{ role: 'org_member' }], daysFromNow(7))
      const before = await keyState(key)
      const update = () => putKey(key, { capgkey: caller.plainKey }, { expires_at: daysFromNow(30).toISOString() })
      try {
        const response = await whileUpdateWaits(holdOrgLock, update, expireOrgRoleMeanwhile('member'))
        expect(response.status).toBe(409)
        await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
        const retry = await update()
        expect(retry.status).toBe(403)
        await expect(retry.json()).resolves.toMatchObject({ error: 'binding_failed' })
        expect(await keyState(key)).toEqual(before)
      }
      finally {
        await setOrgRole('member', ORG_ID, 'org_member')
      }
      await expectUpdated(key, { capgkey: caller.plainKey }, { expires_at: daysFromNow(30).toISOString() })
    })

    it('a deletion asks for a retry when it and an update wait for each other', async () => {
      await untilPostgresStopsTheRequest(async () => {
        const key = await seedKey('admin', [{ role: 'org_member' }], daysFromNow(7))
        const before = await keyState(key)
        const deleteKey = () => fetch(`${BASE_URL}/apikey/${key.id}`, { method: 'DELETE', headers: users.admin.headers })
        // Updates lock the orgs first and the key row second.
        const response = await whileUpdateWaits(
          holdOrgLock,
          deleteKey,
          run => run('SELECT id FROM public.apikeys WHERE id = $1 FOR UPDATE', [key.id]),
        )
        const data = await response.json()
        expect(response.status, JSON.stringify(data)).toBe(409)
        expect(data).toMatchObject({ error: 'failed_to_delete_apikey' })
        expect(await keyState(key)).toEqual(before)
        expect(await keyBindings(key)).toEqual([{ name: 'org_member', org_id: ORG_ID }])
        expect((await deleteKey()).status).toBe(200)
      })
    })

    it('a binding that expires while the update waits is not counted', async () => {
      const key = await seedKey('member', [{ role: 'org_admin' }], daysFromNow(7))
      const response = await whileUpdateWaits(
        holdOrgLock,
        () => putKey(key, users.member.headers, { expires_at: daysFromNow(30).toISOString() }),
        expireKeyBindingsMeanwhile(key),
      )
      expect(response.status).toBe(200)
    })

    it('a channel_preview binding counts only while its app_preview parent is active', async () => {
      const key = await seedKey('member', [{ role: 'app_preview', scope: 'app' }], daysFromNow(7))
      const children = await executeSQL(
        `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct, parent_binding_id)
         SELECT 'apikey', parent.principal_id, roles.id, 'channel', parent.org_id, parent.app_id, $2::uuid, parent.granted_by, 'apikey expiry test', false, parent.id
         FROM public.role_bindings AS parent
         JOIN public.apikeys ON apikeys.rbac_id = parent.principal_id
         JOIN public.roles ON roles.name = 'channel_preview'
         WHERE apikeys.id = $1
         RETURNING parent_binding_id`,
        [key.id, channelRbacId],
      )
      expect(children).toHaveLength(1)
      await expectRefused(key, users.member.headers, { expires_at: daysFromNow(30).toISOString() })
      await executeSQL(
        `UPDATE public.role_bindings SET expires_at = now() - interval '1 day' WHERE id = $1::uuid`,
        [children[0].parent_binding_id],
      )
      await expectUpdated(key, users.member.headers, { expires_at: daysFromNow(30).toISOString() })
    })
  })

  describe('updates that do not widen the expiry', () => {
    it('org_member can shorten, resend the same expiry and rename an org_admin key', async () => {
      const key = await seedKey('member', [{ role: 'org_admin' }], daysFromNow(30))
      const shorter = daysFromNow(7).toISOString()
      await expectUpdated(key, users.member.headers, { expires_at: shorter })
      await expectUpdated(key, users.member.headers, { expires_at: shorter })
      await expectUpdated(key, users.member.headers, { name: 'shortened', expires_at: daysFromNow(5).toISOString() })
      const { expiresAt } = await keyState(key)
      const response = await putKey(key, users.member.headers, { name: 'renamed-only' })
      expect(response.status).toBe(200)
      expect(await keyState(key)).toMatchObject({ name: 'renamed-only', expiresAt })
    })

    it('org_member can add an expiry to an org_admin key without one', async () => {
      const key = await seedKey('member', [{ role: 'org_admin' }], null)
      await expectUpdated(key, users.member.headers, { expires_at: null })
      await expectUpdated(key, users.member.headers, { expires_at: daysFromNow(7).toISOString() })
    })

    it('org_admin can shorten an org_billing_admin key through global_permissions', async () => {
      const key = await seedKey('admin', [{ role: 'org_billing_admin' }], daysFromNow(30))
      await expectUpdated(key, users.admin.headers, { global_permissions: [], expires_at: daysFromNow(7).toISOString() })
    })
  })

  it('checks an API key caller against the bindings of that key, not of its owner', async () => {
    const caller = await seedKey('owner', [{ role: 'org_admin' }], null)
    const headers = { capgkey: caller.plainKey }
    const billingKey = await seedKey('owner', [{ role: 'org_billing_admin' }], daysFromNow(7))
    await expectRefused(billingKey, headers, { expires_at: daysFromNow(30).toISOString() }, { error: 'binding_failed', message: CONTAINMENT_MESSAGE })
    const memberKey = await seedKey('owner', [{ role: 'org_member' }], daysFromNow(7))
    await expectUpdated(memberKey, headers, { expires_at: daysFromNow(30).toISOString() })
  })
})
