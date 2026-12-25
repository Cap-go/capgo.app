import type { PgClient, PgQueryClient } from '../backend/functions/_backend/utils/pg.ts'
import type { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPostgresClient, USER_ID } from './test-utils.ts'

// The invitation rollback against real Postgres, with GoTrue mocked. A dashboard login can
// recreate public.users while the rollback is unfinished: that account must be kept, and
// the invitation must stay acceptable.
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

describe('invitation rollback and dashboard logins', () => {
  let pool: Pool
  let orgId: string
  let email: string
  let magic: string

  beforeAll(async () => {
    pool = await getPostgresClient()
    mocks.pool = pool
  })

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
    mocks.signIn.mockImplementation(async () => ({
      data: { session: { access_token: 'access', refresh_token: 'refresh' }, user: { id: await authUserId() } },
      error: null,
    }))
  })

  afterEach(async () => {
    mocks.afterTransaction = undefined
    await pool.query('DELETE FROM public.invited_user_rollbacks WHERE user_id IN (SELECT id FROM auth.users WHERE email = $1)', [email])
    await pool.query('DELETE FROM public.orgs WHERE id = $1::uuid', [orgId])
    await pool.query('DELETE FROM auth.users WHERE email = $1', [email])
  })

  const createAuthUser = (id: string) => pool.query('INSERT INTO auth.users (id, email) VALUES ($1::uuid, $2)', [id, email])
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

  // Logs in right after the transaction that wrote or claimed the tombstone commits.
  function loginOnceRollbackIsPending() {
    mocks.afterTransaction = async () => {
      const { rows } = await pool.query<{ user_id: string }>(
        `SELECT r.user_id FROM public.invited_user_rollbacks r JOIN auth.users a ON a.id = r.user_id
         WHERE a.email = $1 AND r.created_at > now() - interval '5 minutes'`,
        [email],
      )
      if (!rows[0])
        return
      mocks.afterTransaction = undefined
      await loginToDashboard(rows[0].user_id)
    }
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
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: true })
  })

  it('still refuses an existing user while the rollback is in flight', async () => {
    const userId = await accountWithTombstone('1 minute')
    await loginToDashboard(userId)

    expect((await accept()).status).toBe(409)
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: true, member: false })
  })

  it('keeps an account that logged in between the rollback commit and the deletion', async () => {
    mocks.signIn.mockImplementationOnce(async () => ({ data: { session: null, user: null }, error: { message: 'Temporary failure' } }))
    loginOnceRollbackIsPending()

    expect((await accept()).status).toBe(400)
    const userId = (await authUserId())!
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: false })

    expect((await accept()).status).toBe(200)
    expect((await state(userId)).member).toBe(true)
  })

  it('keeps an account that logged in after a stale tombstone was claimed', async () => {
    const userId = await accountWithTombstone('30 days')
    loginOnceRollbackIsPending()

    expect((await accept()).status).toBe(409)
    expect(mocks.deleteUser).not.toHaveBeenCalled()
    expect(await state(userId)).toEqual({ account: true, profile: true, tombstone: false, member: false })

    expect((await accept()).status).toBe(200)
    expect((await state(userId)).member).toBe(true)
  })

  it('still deletes a stale account that nobody logged in to', async () => {
    const userId = await accountWithTombstone('30 days')

    expect((await accept()).status).toBe(409)
    expect(mocks.deleteUser).toHaveBeenCalledWith(userId)
    expect(await state(userId)).toEqual({ account: false, profile: false, tombstone: false, member: false })

    expect((await accept()).status).toBe(200)
  })
})
