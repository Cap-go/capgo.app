import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lockPurgeQueueTests, unlockPurgeQueueTests } from './purge-queue-test-lock.ts'
import { POSTGRES_URL } from './test-utils.ts'

/**
 * A failed ack (Cloudflare 429) moves the shared purge claim throttle to the
 * end of its Retry-After window. A claim that was already running when that
 * ack committed must not move the throttle back to its own, earlier time.
 */
const PREFIX = `com.test.purge.race.${randomUUID().slice(0, 8)}`
let pool: Pool
let lockClient: PoolClient

async function stateLastClaim(): Promise<Date> {
  const { rows } = await pool.query<{ last_claim_at: Date }>('SELECT last_claim_at FROM public.updates_cache_purge_state WHERE id')
  return rows[0].last_claim_at
}

describe('updates cache purge global back-off', () => {
  let savedLastClaim: string

  beforeAll(async () => {
    pool = new Pool({ connectionString: POSTGRES_URL, max: 5 })
    lockClient = await pool.connect()
    await lockPurgeQueueTests(lockClient)
    // Preserve the original -infinity sentinel and sub-millisecond precision.
    savedLastClaim = (await pool.query<{ stamp: string }>('SELECT last_claim_at::text AS stamp FROM public.updates_cache_purge_state WHERE id')).rows[0].stamp
  })

  afterAll(async () => {
    await pool.query('DELETE FROM public.updates_cache_purge_pending WHERE app_id LIKE $1', [`${PREFIX}%`])
    await pool.query('UPDATE public.updates_cache_purge_state SET last_claim_at = $1 WHERE id', [savedLastClaim])
    await unlockPurgeQueueTests(lockClient)
    lockClient.release()
    await pool.end()
  })

  it('keeps a back-off committed by a failed ack while a claim was running', async () => {
    // One leased app (the failing batch) and one due app the racing claim takes.
    const failedToken = randomUUID()
    await pool.query(
      `INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial, lease_token, leased_until)
       VALUES ($1, 'app', now() - interval '1 minute', true, $3::uuid, now() + interval '2 minutes'),
              ($2, 'app', now() - interval '1 minute', true, NULL, NULL)`,
      [`${PREFIX}.failed`, `${PREFIX}.due`, failedToken],
    )
    await pool.query(`UPDATE public.updates_cache_purge_state SET last_claim_at = now() - interval '1 hour' WHERE id`)

    const acker = await pool.connect()
    const claimer = await pool.connect()
    let ackerOpen = false
    try {
      const { rows: [{ pid: ackerPid }] } = await acker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      const { rows: [{ pid: claimerPid }] } = await claimer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')

      // The failed ack holds the state row, uncommitted.
      await acker.query('BEGIN')
      ackerOpen = true
      await acker.query('SELECT public.ack_updates_cache_purge($1::uuid, false, 60)', [failedToken])

      // The claim reads the old throttle (passes), leases the due app, then
      // waits on the state row the ack holds.
      const claim = claimer.query<{ result: { status: string } }>('SELECT public.claim_updates_cache_purge(10) AS result')
      let claimSettled = false
      void claim.then(() => { claimSettled = true }, () => { claimSettled = true })

      // Commit only once Postgres reports the claim blocked by the ack: that is
      // the interleaving under test (it read the old throttle, then waited).
      const deadline = Date.now() + 10_000
      for (;;) {
        const { rows } = await pool.query<{ blocked: boolean }>('SELECT $1::int = ANY (pg_blocking_pids($2::int)) AS blocked', [ackerPid, claimerPid])
        if (rows[0].blocked)
          break
        if (claimSettled)
          throw new Error(`the claim returned without blocking on the failed ack: ${JSON.stringify((await claim).rows[0]?.result)}`)
        if (Date.now() > deadline)
          throw new Error('the claim never blocked on the failed ack')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      await acker.query('COMMIT')
      ackerOpen = false
      const { rows } = await claim
      expect(rows[0].result.status).toBe('ok')
    }
    finally {
      if (ackerOpen)
        await acker.query('ROLLBACK').catch(() => {})
      acker.release()
      claimer.release()
    }

    // The 60 s back-off survived the claim that finished after it.
    const lastClaim = await stateLastClaim()
    expect(lastClaim.getTime()).toBeGreaterThan(Date.now() + 50_000)
    const { rows } = await pool.query<{ result: { status: string } }>('SELECT public.claim_updates_cache_purge(10) AS result')
    expect(rows[0].result.status).toBe('throttled')
  })
})
