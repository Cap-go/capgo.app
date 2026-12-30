import type { Context } from 'hono'
import type { PoolClient } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { createHash, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { app as agentIdentityApp, AGENT_IDENTITY_PATH } from '../backend/functions/_backend/mcp/agent_identity.ts'
import { app as mcpOauthApp, MCP_OAUTH_PATH } from '../backend/functions/_backend/mcp/oauth.ts'
import { lockRbacBindingTarget } from '../backend/functions/_backend/private/role_bindings.ts'
import { clearConsoleQueryCatalogCache, runConsoleQuery } from '../backend/functions/_backend/private/console_query_run.ts'
import { deleteOwnedApiKeyByIdentifier } from '../backend/functions/_backend/public/apikey/scope.ts'
import { deleteMember } from '../backend/functions/_backend/public/organization/members/delete.ts'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { POSTGRES_URL } from './test-utils.ts'

const pool = new Pool({ connectionString: POSTGRES_URL, max: 3 })

afterAll(async () => {
  await pool.end()
})

async function waitUntilBlocked(pid: number, blockerPid: number) {
  await expect.poll(async () => {
    const result = await pool.query('SELECT $2::int = ANY(pg_catalog.pg_blocking_pids($1::int)) AS blocked', [pid, blockerPid])
    return result.rows[0].blocked
  }, { timeout: 10_000, interval: 25 }).toBe(true)
}

describe('role binding locks against PUT /apikey', () => {
  it('waits for the API-key principal without holding the org', async () => {
    const principalId = randomUUID()
    const orgId = randomUUID()
    const renewal = await pool.connect()
    const binding = await pool.connect()
    let bindingLocks: Promise<unknown> | undefined

    try {
      const renewalPid = (await renewal.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      const bindingPid = (await binding.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
      await renewal.query('BEGIN')
      await renewal.query('SET LOCAL lock_timeout = \'3s\'')
      await binding.query('BEGIN')

      // PUT /apikey holds the principal and has not locked its orgs yet.
      await renewal.query('SELECT public.lock_rbac_apikey_principal($1::uuid)', [principalId])
      bindingLocks = lockRbacBindingTarget(binding, { principalType: 'apikey', principalId, orgId })
      bindingLocks.catch(() => {})
      await waitUntilBlocked(bindingPid, renewalPid)

      // With the opposite order the binding session would hold this lock: 55P03 or 40P01.
      await renewal.query('SELECT public.lock_rbac_orgs($1::uuid)', [orgId])
      await renewal.query('COMMIT')
      await bindingLocks
      await binding.query('COMMIT')
    }
    finally {
      await renewal.query('ROLLBACK')
      await bindingLocks?.catch(() => {})
      await binding.query('ROLLBACK')
      renewal.release()
      binding.release()
    }
  })
})

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

interface Fixture {
  ownerId: string
  memberId: string
  memberEmail: string
  orgId: string
  destinationOrgId: string
  appId: string
  apikeyId: number
  rbacId: string
  key: string
}

// PUT /apikey locks the API-key principal, then the key row, then orgs. Every other path
// must wait for the principal before it holds a key row or an org.
describe('api key paths lock the principal before the key row and the org', () => {
  const fixtures: Fixture[] = []

  beforeAll(() => {
    vi.stubEnv('MAIN_SUPABASE_DB_URL', POSTGRES_URL)
    vi.stubEnv('WEBAPP_URL', 'http://localhost:5173')
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    for (const f of fixtures) {
      await pool.query('DELETE FROM public.apikeys WHERE id = $1', [f.apikeyId])
      await pool.query('DELETE FROM public.orgs WHERE id = ANY($1::uuid[])', [[f.orgId, f.destinationOrgId]])
      await pool.query('DELETE FROM public.users WHERE id = ANY($1::uuid[])', [[f.ownerId, f.memberId]])
      await pool.query('DELETE FROM auth.users WHERE id = ANY($1::uuid[])', [[f.ownerId, f.memberId]])
    }
  })

  /** An org with an owner and an org_admin member; the member's key is org_admin and has an app binding. */
  async function createFixture(): Promise<Fixture> {
    const id = randomUUID()
    const f: Fixture = {
      ownerId: randomUUID(),
      memberId: randomUUID(),
      memberEmail: `lock-order-member-${id}@test.local`,
      orgId: randomUUID(),
      destinationOrgId: randomUUID(),
      appId: `com.lockorder.a${id.replaceAll('-', '')}`,
      apikeyId: 0,
      rbacId: randomUUID(),
      key: randomUUID(),
    }
    for (const [userId, email] of [[f.ownerId, `lock-order-owner-${id}@test.local`], [f.memberId, f.memberEmail]]) {
      await pool.query('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [userId, email])
      await pool.query('INSERT INTO public.users (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [userId, email])
    }
    for (const orgId of [f.orgId, f.destinationOrgId])
      await pool.query('INSERT INTO public.orgs (id, name, management_email, created_by) VALUES ($1, $2, $3, $4)', [orgId, `Lock order ${orgId}`, `lock-order-${orgId}@test.local`, f.ownerId])
    await pool.query('INSERT INTO public.org_users (user_id, org_id, rbac_role_name) VALUES ($1, $2, \'org_admin\')', [f.memberId, f.orgId])
    await pool.query('INSERT INTO public.apps (app_id, owner_org, icon_url, user_id, name) VALUES ($1, $2, \'\', $3, $1)', [f.appId, f.orgId, f.ownerId])
    const { rows: [apikey] } = await pool.query(
      'INSERT INTO public.apikeys (user_id, key, name, rbac_id, expires_at) VALUES ($1, $2, \'lock order\', $3, now() + interval \'7 days\') RETURNING id',
      [f.memberId, f.key, f.rbacId],
    )
    f.apikeyId = Number(apikey.id)
    await pool.query(
      `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
       SELECT 'apikey', $1::uuid, r.id, r.scope_type, $2::uuid, CASE WHEN r.scope_type = 'app' THEN a.id END, $3::uuid, 'lock order test', true
       FROM public.roles r CROSS JOIN public.apps a
       WHERE r.name IN ('org_admin', 'app_developer') AND a.app_id = $4`,
      [f.rbacId, f.orgId, f.ownerId, f.appId],
    )
    await pool.query(
      `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
       SELECT 'user', $1::uuid, id, 'org', $2::uuid, $3::uuid, 'lock order test', true FROM public.roles WHERE name = 'org_admin'
       ON CONFLICT DO NOTHING`,
      [f.memberId, f.orgId, f.ownerId],
    )
    fixtures.push(f)
    return f
  }

  /** Runs `handler` in a request that is signed in as `userId`. */
  async function asUser<T>(userId: string, handler: (c: Context<any>) => Promise<T>): Promise<T> {
    let result: T | undefined
    let error: unknown
    const app = new Hono<any>()
    app.all('*', async (c) => {
      c.set('auth', { userId, authType: 'jwt', apikey: null, jwt: 'signed-in', claims: {} })
      try {
        result = await handler(c)
      }
      catch (caught) {
        error = caught
      }
      return c.body(null)
    })
    await app.request('http://local/', undefined, {})
    if (error)
      throw error
    return result as T
  }

  const lockRow = (f: Fixture) => ['SELECT id FROM public.apikeys WHERE id = $1 FOR UPDATE', f.apikeyId] as const
  const lockOrg = (f: Fixture) => ['SELECT public.lock_rbac_orgs($1::uuid)', f.orgId] as const

  /** Holds the principal, starts `path`, and takes the next PUT /apikey lock while `path` waits. */
  async function expectPrincipalFirst<T>(f: Fixture, next: readonly [string, unknown], path: () => Promise<T>): Promise<T> {
    const renewal = await pool.connect()
    let running: Promise<T> | undefined
    try {
      const { rows: [{ pid }] } = await renewal.query('SELECT pg_backend_pid() AS pid')
      await renewal.query('BEGIN')
      await renewal.query('SET LOCAL lock_timeout = \'3s\'')
      await renewal.query('SELECT public.lock_rbac_apikey_principal($1::uuid)', [f.rbacId])
      let finished = false
      running = path()
      running.then(() => { finished = true }, () => { finished = true })
      await expect.poll(async () => {
        const { rows } = await pool.query('SELECT 1 FROM pg_catalog.pg_stat_activity WHERE $1::int = ANY(pg_catalog.pg_blocking_pids(pid))', [pid])
        return finished || rows.length > 0
      }, { timeout: 10_000, interval: 25 }).toBe(true)
      if (finished)
        throw new Error(`The path did not wait for the principal: ${JSON.stringify(await running)}`)
      // With the opposite order `path` would hold this lock already: 55P03 or 40P01.
      await renewal.query(next[0], [next[1]])
      await renewal.query('COMMIT')
      return await running
    }
    finally {
      await renewal.query('ROLLBACK')
      await running?.catch(() => {})
      renewal.release()
    }
  }

  /** Runs `sql` with request claims in a transaction, like an RPC call. */
  async function runAs(settings: Record<string, string>, run: (client: PoolClient) => Promise<unknown>, end: 'COMMIT' | 'ROLLBACK' = 'COMMIT') {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      for (const [name, value] of Object.entries(settings))
        await client.query('SELECT set_config($1, $2, true)', [name, value])
      const result = await run(client)
      await client.query(end)
      return result
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  }

  const keyExists = async (f: Fixture) => (await pool.query('SELECT 1 FROM public.apikeys WHERE id = $1', [f.apikeyId])).rows.length === 1
  const bindingCount = async (f: Fixture) => (await pool.query('SELECT 1 FROM public.role_bindings WHERE principal_id = $1', [f.rbacId])).rows.length

  it.each(['id', 'key'] as const)('deletes a key by %s', async (by) => {
    const f = await createFixture()

    const result = await expectPrincipalFirst(f, lockRow(f), () => asUser(f.memberId, c =>
      deleteOwnedApiKeyByIdentifier(c, c.get('auth'), by === 'id' ? String(f.apikeyId) : f.key)))

    expect(result).toEqual({ deleted: true, error: null })
    expect(await keyExists(f)).toBe(false)
    expect(await bindingCount(f)).toBe(0)
  })

  it.each(['cold', 'warm'] as const)('deletes a key from the console with a %s query catalog', async (catalog) => {
    const f = await createFixture()
    const session = { role: 'authenticated' as const, claims: { sub: f.memberId } }
    clearConsoleQueryCatalogCache()
    if (catalog === 'warm')
      await asUser(f.memberId, c => runConsoleQuery(c, { kind: 'table', name: 'apikeys', args: [], operations: [{ method: 'select', args: ['id'] }] }, session))

    const result = await expectPrincipalFirst(f, lockRow(f), () => asUser(f.memberId, c => runConsoleQuery(c, {
      kind: 'table',
      name: 'apikeys',
      args: [],
      operations: [{ method: 'delete', args: [] }, { method: 'eq', args: ['id', f.apikeyId] }, { method: 'select', args: ['id'] }],
    }, session)))

    expect(result.error).toBeNull()
    expect(result.data).toEqual([{ id: f.apikeyId }])
    expect(await keyExists(f)).toBe(false)
  })

  it('rotates a key through regenerate_hashed_apikey', async () => {
    const f = await createFixture()

    const id = await expectPrincipalFirst(f, lockRow(f), () => runAs(
      { 'request.headers': JSON.stringify({ capgkey: f.key }) },
      async client => (await client.query('SELECT id, key FROM public.regenerate_hashed_apikey($1::bigint)', [f.apikeyId])).rows[0].id,
    ))

    expect(Number(id)).toBe(f.apikeyId)
  })

  it('cleans up expired keys, and keeps one that was renewed meanwhile', async () => {
    const f = await createFixture()
    await pool.query('UPDATE public.apikeys SET expires_at = now() - interval \'31 days\' WHERE id = $1', [f.apikeyId])

    await expectPrincipalFirst(
      f,
      ['UPDATE public.apikeys SET expires_at = now() + interval \'1 day\' WHERE id = $1', f.apikeyId],
      () => pool.query('SELECT public.cleanup_expired_apikeys()'),
    )

    expect(await keyExists(f)).toBe(true)
  })

  async function insertGrant(f: Fixture, refreshToken: string) {
    await pool.query(
      `INSERT INTO public.mcp_oauth_requests (client_id, client_name, redirect_uri, code_challenge, issuer, status, user_id, apikey_id, expires_at, refresh_token_hash, encrypted_refresh_token, apikey_lifetime_seconds, refresh_expires_at, granted_key_hash)
       VALUES ('lock-order', 'lock order', 'http://localhost/cb', 'challenge', 'http://local', 'approved', $1, $2, now() + interval '1 hour', $3, 'unreadable', 3600, now() + interval '1 hour', $4)`,
      [f.memberId, f.apikeyId, sha256(refreshToken), sha256(f.key)],
    )
  }

  const post = (url: string, body: Record<string, string>) => new Request(`http://local${url}`, { method: 'POST', body: new URLSearchParams(body) })

  it.each(['access token', 'refresh token'] as const)('revokes an MCP grant by %s', async (kind) => {
    const f = await createFixture()
    const refreshToken = randomUUID()
    await insertGrant(f, refreshToken)

    const response = await expectPrincipalFirst(f, lockRow(f), async () =>
      mcpOauthApp.request(post(`${MCP_OAUTH_PATH}/revoke`, { token: kind === 'access token' ? f.key : refreshToken }), undefined, {}))

    expect(response.status).toBe(200)
    expect(await keyExists(f)).toBe(false)
  })

  it('refreshes an MCP grant', async () => {
    const f = await createFixture()
    const refreshToken = randomUUID()
    await insertGrant(f, refreshToken)

    // The stored token cannot be decrypted, so the refresh stops after its locks.
    const response = await expectPrincipalFirst(f, lockRow(f), async () =>
      mcpOauthApp.request(post(`${MCP_OAUTH_PATH}/token`, { grant_type: 'refresh_token', refresh_token: refreshToken }), undefined, {}))

    expect(response.status).toBe(400)
    expect(await keyExists(f)).toBe(true)
  })

  it('deletes uncollected agent keys on registration', async () => {
    const f = await createFixture()
    await pool.query(
      `INSERT INTO public.agent_identity_registrations (login_hint, claim_token_hash, public_key, encrypted_private_key, status, user_id, apikey_id, expires_at)
       VALUES ($1, $2, 'public', 'private', 'approved', $3, $4, now() - interval '2 days')`,
      [f.memberEmail, sha256(randomUUID()), f.memberId, f.apikeyId],
    )

    const response = await expectPrincipalFirst(f, lockRow(f), async () =>
      agentIdentityApp.request(post(AGENT_IDENTITY_PATH, { type: 'service_auth', login_hint: f.memberEmail }), undefined, {}))

    expect(response.status).toBe(200)
    expect(await keyExists(f)).toBe(false)
  })

  it.each([
    ['INSERT', 'INSERT INTO public.apikey_global_permissions (apikey_rbac_id, permission_key, granted_by, reason) VALUES ($1, public.rbac_perm_org_create(), NULL, \'lock order\')'],
    ['UPDATE', 'UPDATE public.apikey_global_permissions SET reason = \'changed\' WHERE apikey_rbac_id = $1'],
    ['DELETE', 'DELETE FROM public.apikey_global_permissions WHERE apikey_rbac_id = $1'],
  ])('changes a global permission: %s', async (operation, sql) => {
    const f = await createFixture()
    if (operation !== 'INSERT')
      await pool.query('INSERT INTO public.apikey_global_permissions (apikey_rbac_id, permission_key, reason) VALUES ($1, public.rbac_perm_org_create(), \'lock order\')', [f.rbacId])

    await expectPrincipalFirst(f, lockRow(f), () => pool.query(sql, [f.rbacId]))
  })

  it('removes a member with DELETE /organization/members', async () => {
    const f = await createFixture()

    const response = await expectPrincipalFirst(f, lockOrg(f), () => asUser(f.ownerId, c =>
      deleteMember(c, { orgId: f.orgId, email: f.memberEmail }, null as any)))

    expect(response.status).toBe(200)
    expect(await bindingCount(f)).toBe(0)
  })

  it('removes a membership row directly', async () => {
    const f = await createFixture()

    await expectPrincipalFirst(f, lockOrg(f), () =>
      pool.query('DELETE FROM public.org_users WHERE user_id = $1 AND org_id = $2', [f.memberId, f.orgId]))

    expect(await bindingCount(f)).toBe(0)
  })

  it('schedules an account for deletion with delete_user', async () => {
    const f = await createFixture()
    await pool.query('UPDATE auth_cf.users SET last_sign_in_at = now() WHERE id = $1', [f.memberId])
    await pool.query(
      'INSERT INTO public.user_security (user_id, email_otp_verified_at) VALUES ($1, now()) ON CONFLICT (user_id) DO UPDATE SET email_otp_verified_at = now()',
      [f.memberId],
    )

    await expectPrincipalFirst(f, lockRow(f), () => runAs(
      { 'request.jwt.claims': JSON.stringify({ sub: f.memberId, role: 'authenticated' }), 'request.jwt.claim.sub': f.memberId },
      client => client.query('SELECT public.delete_user()'),
    ))

    expect(await keyExists(f)).toBe(false)
  })

  // The owner's org is deleted with the account; the member's own bindings go with the member.
  it.each(['memberId', 'ownerId'] as const)('deletes the due account of %s', async (account) => {
    const f = await createFixture()
    await pool.query('INSERT INTO public.to_delete_accounts (account_id, removal_date, removed_data) VALUES ($1, now() - interval \'1 day\', \'{}\')', [f[account]])

    const result = await expectPrincipalFirst(f, lockOrg(f), () => pool.query('SELECT deleted_user_ids FROM public.delete_accounts_marked_for_deletion()'))

    expect(result.rows[0].deleted_user_ids).toContain(f[account])
    expect(await bindingCount(f)).toBe(0)
  })

  it('transfers an app', async () => {
    const f = await createFixture()

    await expectPrincipalFirst(f, lockOrg(f), () => runAs(
      { 'request.jwt.claims': JSON.stringify({ sub: f.ownerId, role: 'authenticated' }), 'request.jwt.claim.sub': f.ownerId },
      client => client.query('SELECT public.transfer_app($1, $2::uuid)', [f.appId, f.destinationOrgId]),
    ))

    const { rows } = await pool.query('SELECT owner_org FROM public.apps WHERE app_id = $1', [f.appId])
    expect(rows[0].owner_org).toBe(f.destinationOrgId)
    // Only the org binding is left: the app binding belonged to the former owner.
    expect(await bindingCount(f)).toBe(1)
  })
})
