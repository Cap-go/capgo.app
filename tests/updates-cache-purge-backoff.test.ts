import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { POSTGRES_URL } from './test-utils.ts'

/**
 * A failed ack (Cloudflare 429) moves the shared purge claim throttle to the
 * end of its Retry-After window. A claim that was already running when that
 * ack committed must not move the throttle back to its own, earlier time.
 */
const PREFIX = `com.test.purge.race.${randomUUID().slice(0, 8)}`
let pool: Pool

async function stateLastClaim(): Promise<Date> {
  const { rows } = await pool.query<{ last_claim_at: Date }>('SELECT last_claim_at FROM public.updates_cache_purge_state WHERE id')
  return rows[0].last_claim_at
}

describe('updates cache purge global back-off', () => {
  let savedLastClaim: Date

  beforeAll(async () => {
    pool = new Pool({ connectionString: POSTGRES_URL, max: 3 })
    savedLastClaim = await stateLastClaim()
  })

  afterAll(async () => {
    await pool.query('DELETE FROM public.updates_cache_purge_pending WHERE app_id LIKE $1', [`${PREFIX}%`])
    await pool.query('UPDATE public.updates_cache_purge_state SET last_claim_at = $1 WHERE id', [savedLastClaim])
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
    try {
      // The failed ack holds the state row, uncommitted.
      await acker.query('BEGIN')
      await acker.query('SELECT public.ack_updates_cache_purge($1::uuid, false, 60)', [failedToken])

      // The claim reads the old throttle (passes), leases the due app, then
      // waits on the state row the ack holds.
      const claim = claimer.query<{ result: { status: string } }>('SELECT public.claim_updates_cache_purge(10) AS result')
      await new Promise(resolve => setTimeout(resolve, 500))
      await acker.query('COMMIT')
      const { rows } = await claim
      expect(rows[0].result.status).toBe('ok')
    }
    finally {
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
