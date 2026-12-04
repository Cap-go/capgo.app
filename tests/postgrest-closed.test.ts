import { describe, expect, it } from 'vitest'
import { getPostgresClient } from './test-utils'

// The Capgo cloud closes hosted PostgREST to API clients (anon, authenticated)
// with this db_pre_request, set by scripts/close-public-postgrest.sh in the
// production release. Internal calls with the secret key (service_role) pass.
async function preRequestAs(role: string) {
  const pool = await getPostgresClient()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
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

describe('hosted PostgREST pre-request', () => {
  it.each(['anon', 'authenticated'])('refuses %s with a PostgREST 403', async (role) => {
    const error = await preRequestAs(role)
    expect(error?.code).toBe('PGRST')
    expect(JSON.parse(error?.message ?? '{}')).toMatchObject({ code: '42501', message: expect.stringContaining('npx @capgo/cli@latest') })
    expect(JSON.parse(error?.detail ?? '{}')).toEqual({ status: 403, headers: {} })
  })

  it('lets internal service_role calls through', async () => {
    expect(await preRequestAs('service_role')).toBeNull()
  })
})
