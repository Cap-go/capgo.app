import { describe, expect, it } from 'vitest'
import { executeSQL, getPostgresClient } from './test-utils'

// Hosted PostgREST is closed to API clients (anon, authenticated) through its
// db_pre_request; internal calls with the secret key (service_role) pass.
// The block starts one hour after the migration, so each case pins the start in
// a rolled-back transaction.
async function preRequestAs(role: string, closedAt: string) {
  const pool = await getPostgresClient()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`CREATE OR REPLACE FUNCTION public.postgrest_public_closed_at() RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT '${closedAt}'::timestamptz $$`)
    await client.query(`SET LOCAL ROLE ${role}`)
    await client.query('SELECT public.postgrest_pre_request()')
    return null
  }
  catch (error) {
    return error as { code?: string, message?: string, detail?: string }
  }
  finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

describe('hosted PostgREST is closed to API clients', () => {
  it('is the db_pre_request of the PostgREST role', async () => {
    const [row] = await executeSQL<{ rolconfig: string[] | null }>('SELECT rolconfig FROM pg_catalog.pg_roles WHERE rolname = \'authenticator\'')
    expect(row.rolconfig).toContain('pgrst.db_pre_request=public.postgrest_pre_request')
  })

  it.each(['anon', 'authenticated'])('refuses %s with a PostgREST 403 once the block has started', async (role) => {
    const error = await preRequestAs(role, '-infinity')
    expect(error?.code).toBe('PGRST')
    expect(JSON.parse(error?.message ?? '{}')).toMatchObject({ code: '42501', message: expect.stringContaining('npx @capgo/cli@latest') })
    expect(JSON.parse(error?.detail ?? '{}')).toEqual({ status: 403, headers: {} })
  })

  it('lets anon through before the block starts', async () => {
    expect(await preRequestAs('anon', 'infinity')).toBeNull()
  })

  it('lets internal service_role calls through', async () => {
    expect(await preRequestAs('service_role', '-infinity')).toBeNull()
  })
})
