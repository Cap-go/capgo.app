import type { PoolClient } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import type { PgClient, PgQueryClient } from '../backend/functions/_backend/utils/pg.ts'
import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { POSTGRES_URL, USER_ID } from './test-utils.ts'

// The invitation rollback against real Postgres, with GoTrue mocked. A dashboard login can
// come at any point of an unfinished rollback: an account that someone logged in to must be
// kept, and the invitation must stay acceptable.
const mocks = vi.hoisted(() => ({
  pool: undefined as Pool | undefined,
  afterTransaction: undefined as (() => Promise<void>) | undefined,
  createUser: vi.fn(),
  deleteUser: vi.fn(),
  signIn: vi.fn(),
}))
vi.mock('../backend/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()
  return {
    ...actual,
    getPgClient: async () => mocks.pool,
    closeClient: () => {},
    withPgTransaction: async <T>(pg: PgClient, run: (client: PgQueryClient) => Promise<T>) => {
      const result = await actual.withPgTransaction(pg, run)
      await mocks.afterTransaction?.()
      return result
    },
  }
})
vi.mock('../backend/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: () => ({ createUser: mocks.createUser, deleteUser: mocks.deleteUser }),
}))
vi.mock('../backend/functions/_backend/utils/gotrue_auth.ts', () => ({
  gotrueAuth: () => ({ signInWithPassword: mocks.signIn }),
}))
vi.mock('../backend/functions/_backend/utils/organization_invitation_posthog.ts', () => ({
  captureOrganizationInvitationPosthogEvent: vi.fn(),
  sanitizeOrganizationInvitationFailureReason: (_error: unknown, fallback: string) => fallback,
}))
vi.mock('../backend/functions/_backend/utils/user_preferences.ts', () => ({
  syncUserPreferenceTags: vi.fn(),
}))

const { app } = await import('../backend/functions/_backend/private/accept_invitation.ts')
const { claimInvitedUserId } = await import('../backend/functions/_backend/private/auth_queries.generated.ts')

describe('invitation rollback and dashboard logins', () => {
  let pool: Pool
  let orgId: string
  let email: string
  let magic: string

  // Not the shared test pool: it has one connection, and these tests need concurrent sessions.
  beforeAll(() => {
    pool = new Pool({ connectionString: POSTGRES_URL, max: 4 })
    mocks.pool = pool
  })

  afterAll(() => pool.end())

  beforeEach(async () => {
    vi.resetAllMocks()
    mocks.afterTransaction = undefined
    orgId = randomUUID()
    email = `rollback-${orgId}@example.com`
    magic = `rollback-${orgId}`
    await pool.query(
      `INSERT INTO public.orgs (id, created_by, name, management_email) VALUES ($1::uuid, $2::uuid, 'Rollback Test Org', $3)`,
      [orgId, USER_ID, `org-${email}`],
    )
    await pool.query(
      `INSERT INTO public.tmp_users (email, org_id, rbac_role_name, invite_magic_string, first_name, last_name, invited_by_user_id)
       VALUES ($1, $2::uuid, public.rbac_role_org_member(), $3, 'Rollback', 'Invitee', $4::uuid)`,
      [email, orgId, magic, USER_ID],
    )
    // GoTrue keeps one account per email.
    mocks.createUser.mockImplementation(async ({ id }: { id: string }) => {
      if (await authUserId())
        return { data: { user: null }, error: { status: 422, code: 'email_exists', message: 'User already registered' } }
      await createAuthUser(id)
      return { data: { user: { id } }, error: null }
    })
    mocks.deleteUser.mockImplementation(async (id: string) => {
      await pool.query('DELETE FROM auth.users WHERE id = $1::uuid', [id])
      return { error: null }
    })
    mocks.signIn.mockImplementation(async () => {
      await signInToGotrue()
      return { data: { session: { access_token: 'access', refresh_token: 'refresh' }, user: { id: await authUserId() } }, error: null }
    })
  })

  afterEach(async () => {
    mocks.afterTransaction = undefined
    await pool.query('DELETE FROM public.invited_user_rollbacks WHERE user_id IN (SELECT id FROM auth.users WHERE email = $1)', [email])
    await pool.query('DELETE FROM public.orgs WHERE id = $1::uuid', [orgId])
    await pool.query('DELETE FROM auth.users WHERE email = $1', [email])
  })

  const createAuthUser = (id: string) => pool.query('INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2)', [id, email])
  const signInToGotrue = () => pool.query('UPDATE auth.users SET last_sign_in_at = clock_timestamp() WHERE email = $1', [email])
  // The console creates the missing profile right after the GoTrue login.
  const loginToDashboard = (id: string) => pool.query('INSERT INTO public.users (id, email) VALUES ($1::uuid, $2)', [id, email])

  async function authUserId() {
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM auth.users WHERE email = $1', [email])
    return rows[0]?.id
  }

  async function state(userId: string) {
    const { rows } = await pool.query<{ account: boolean, profile: boolean, tombstone: boolean, member: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = $1::uuid) AS account,
              EXISTS (SELECT 1 FROM public.users WHERE id = $1::uuid) AS profile,
              EXISTS (SELECT 1 FROM public.invited_user_rollbacks WHERE user_id = $1::uuid) AS tombstone,
              EXISTS (SELECT 1 FROM public.org_users WHERE user_id = $1::uuid AND org_id = $2::uuid AND is_invite IS FALSE) AS member`,
      [userId, orgId],
    )
    return rows[0]
  }

  // Runs `action` once, after the given transaction of the rollback has committed:
  // 1 wrote the tombstone and removed public.users, 2 decided about the GoTrue account.
  function onRollbackTransaction(step: number, action: (userId: string) => Promise<unknown>) {
    let userId: string | undefined
    let transactions = 0
    mocks.afterTransaction = async () => {
      userId ??= (await pool.query<{ user_id: string }>(
        'SELECT r.user_id FROM public.invited_user_rollbacks r JOIN auth.users a ON a.id = r.user_id WHERE a.email = $1',
        [email],
      )).rows[0]?.user_id
      if (!userId || ++transactions !== step)
        return
      mocks.afterTransaction = undefined
      await action(userId)
    }
  }

  const failFirstSignIn = () => mocks.signIn.mockImplementationOnce(async () => ({ data: { session: null, user: null }, error: { message: 'Temporary failure' } }))

  async function waitUntilBlocking(client: PoolClient) {
    const { rows: [{ pid }] } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    await vi.waitFor(async () => {
      const { rows } = await pool.query('SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [pid])
      expect(rows).toHaveLength(1)
    }, { interval: 20, timeout: 5000 })
  }

  async function accountWithTombstone(age: string) {
    const id = randomUUID()
    await createAuthUser(id)
    await pool.query('INSERT INTO public.invited_user_rollbacks (user_id, created_at) VALUES ($1::uuid, now() - $2::interval)', [id, age])
    return id
  }

  const accept = () => app.request(new Request('http://localhost/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ magic_invite_string: magic, opt_for_newsletters: false, password: 'Password1!' }),
  }))

  it('accepts the invitation of an existing user whose old rollback never finished', async () => {
    const userId = await accountWithTombstone('30 days')
    await loginToDashboard(userId)

    expect((await accept()).status).toBe(200)
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: true })
  })

  it('still refuses an existing user while the rollback is in flight', async () => {
    const userId = await accountWithTombstone('1 minute')
    await loginToDashboard(userId)

    expect((await accept()).status).toBe(409)
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: true, member: false })
  })

  it('keeps an account that logged in between the rollback commit and the deletion', async () => {
    failFirstSignIn()
    onRollbackTransaction(1, loginToDashboard)

    expect((await accept()).status).toBe(400)
    const userId = (await authUserId())!
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: false })

    expect((await accept()).status).toBe(200)
    expect((await state(userId)).member).toBe(true)
  })

  it('never deletes an account whose dashboard login succeeded after the rollback checked it', async () => {
    failFirstSignIn()
    let login: { userId: string, succeeded: boolean } | undefined
    onRollbackTransaction(2, async (userId) => {
      login = { userId, succeeded: await loginToDashboard(userId).then(() => true, () => false) }
    })

    expect((await accept()).status).toBe(400)
    expect(login).toBeDefined()
    // Either the login was refused because the account is gone, or the account is still there.
    const { account, profile } = await state(login!.userId)
    expect({ account, profile }).toEqual({ account: login!.succeeded, profile: login!.succeeded })

    expect((await accept()).status).toBe(200)
  })

  it('waits for a dashboard login that has not committed yet, then keeps the account', async () => {
    failFirstSignIn()
    const login = await pool.connect()
    let committed: Promise<unknown> | undefined
    try {
      onRollbackTransaction(1, async (userId) => {
        await login.query('BEGIN')
        await login.query('INSERT INTO public.users (id, email) VALUES ($1::uuid, $2)', [userId, email])
        committed = waitUntilBlocking(login).finally(() => login.query('COMMIT'))
      })

      expect((await accept()).status).toBe(400)
      await committed
    }
    finally {
      login.release()
    }
    const userId = (await authUserId())!
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: false })
  })

  it('refuses a dashboard login that waited for the deletion', async () => {
    const userId = await accountWithTombstone('1 minute')
    const cleaner = await pool.connect()
    try {
      await cleaner.query('BEGIN')
      const { rows } = await cleaner.query<{ status: string }>(
        'SELECT public.delete_rolled_back_invited_user(user_id, lease_token) AS status FROM public.invited_user_rollbacks WHERE user_id = $1::uuid',
        [userId],
      )
      expect(rows[0].status).toBe('DELETED')
      const login = loginToDashboard(userId).then(() => 'succeeded', (error: { code?: string }) => error.code)
      await waitUntilBlocking(cleaner).finally(() => cleaner.query('COMMIT'))
      expect(await login).toBe('23503')
    }
    finally {
      cleaner.release()
    }
    expect(await state(userId)).toEqual({ account: false, profile: false, tombstone: false, member: false })
  })

  it('keeps an account with a GoTrue login whose profile is not created yet', async () => {
    failFirstSignIn()
    onRollbackTransaction(1, signInToGotrue)

    expect((await accept()).status).toBe(400)
    const userId = (await authUserId())!
    expect(await state(userId)).toEqual({ account: true, profile: false, tombstone: false, member: false })

    expect((await accept()).status).toBe(200)
    expect((await state(userId)).member).toBe(true)
  })

  it('still deletes the account when only the failed attempt itself signed in', async () => {
    await pool.query('UPDATE public.tmp_users SET invited_by_user_id = NULL WHERE invite_magic_string = $1', [magic])

    expect((await accept()).status).toBe(403)
    expect(await authUserId()).toBeUndefined()
    const { rows } = await pool.query('SELECT 1 FROM public.users WHERE email = $1', [email])
    expect(rows).toHaveLength(0)
  })

  it('refuses an account without a profile while its rollback is in flight', async () => {
    const userId = await accountWithTombstone('1 minute')

    expect((await accept()).status).toBe(409)
    expect(await state(userId)).toEqual({ account: true, profile: false, tombstone: true, member: false })
  })

  it('adopts the account of a rollback that died, which can then no longer delete it', async () => {
    const userId = await accountWithTombstone('30 days')
    const { rows: [{ lease_token }] } = await pool.query<{ lease_token: string }>('SELECT lease_token FROM public.invited_user_rollbacks WHERE user_id = $1::uuid', [userId])

    expect((await accept()).status).toBe(200)
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: true })

    const { rows } = await pool.query('SELECT public.delete_rolled_back_invited_user($1::uuid, $2::uuid) AS status', [userId, lease_token])
    expect(rows).toEqual([{ status: 'EXPIRED' }])
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: true })
  })

  it('gives two concurrent claims of one invitation different user IDs', async () => {
    const storedId = async () => (await pool.query<{ future_uuid: string }>('SELECT future_uuid FROM public.tmp_users WHERE invite_magic_string = $1', [magic])).rows[0].future_uuid
    const originalId = await storedId()
    const first = await pool.connect()
    try {
      await first.query('BEGIN')
      const firstClaim = await claimInvitedUserId.run(first, { magicInviteString: magic })
      const { rows: [{ future_uuid: rotatedId }] } = await first.query<{ future_uuid: string }>('SELECT future_uuid FROM public.tmp_users WHERE invite_magic_string = $1', [magic])

      // Starts while the first claim is uncommitted, so its snapshot still has the original ID.
      const secondClaim = claimInvitedUserId.run(pool, { magicInviteString: magic })
      await waitUntilBlocking(first).finally(() => first.query('COMMIT'))

      expect(firstClaim).toEqual({ user_id: originalId })
      expect(await secondClaim).toEqual({ user_id: rotatedId })
      expect(new Set([originalId, rotatedId, await storedId()]).size).toBe(3)
    }
    finally {
      first.release()
    }
  })
})
