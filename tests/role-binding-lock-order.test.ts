import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { lockRbacBindingTarget } from '../backend/functions/_backend/private/role_bindings.ts'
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
