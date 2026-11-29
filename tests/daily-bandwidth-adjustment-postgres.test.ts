import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { DAILY_BANDWIDTH_REPAIR_LOCK, upsertDailyBandwidth } from '../supabase/functions/_backend/utils/daily_bandwidth.ts'
import { getPostgresClient, POSTGRES_URL } from './test-utils.ts'

afterAll(async () => (await getPostgresClient()).end())

describe('daily_bandwidth_adjustment', () => {
  it('keeps the historical repair through cron_stat_app refreshes', async () => {
    const client = await (await getPostgresClient()).connect()
    const appId = `com.test.bandwidth.repair.${randomUUID()}`
    const bandwidthOf = async (date: string) => {
      const { rows } = await client.query<{ bandwidth: string }>('SELECT bandwidth FROM public.daily_bandwidth WHERE app_id = $1 AND date = $2', [appId, date])
      return rows[0] ? Number(rows[0].bandwidth) : null
    }
    try {
      await client.query('BEGIN')
      await client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, date, repaired_bandwidth, source) VALUES ($1, '2026-11-01', 900, 'test')`, [appId])

      // The larger of the Analytics Engine total and the repaired floor; a day without one is written as is.
      await upsertDailyBandwidth(client, [{ app_id: appId, date: '2026-11-01', bandwidth: 100 }, { app_id: appId, date: '2026-11-02', bandwidth: 50 }])
      expect(await bandwidthOf('2026-11-01')).toBe(900)
      expect(await bandwidthOf('2026-11-02')).toBe(50)

      // A later refresh never adds to the floor, and a higher Analytics Engine total wins.
      await upsertDailyBandwidth(client, [{ app_id: appId, date: '2026-11-01', bandwidth: 120 }])
      expect(await bandwidthOf('2026-11-01')).toBe(900)
      await upsertDailyBandwidth(client, [{ app_id: appId, date: '2026-11-01', bandwidth: 1200 }])
      expect(await bandwidthOf('2026-11-01')).toBe(1200)

      await expect(client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, date, repaired_bandwidth, source) VALUES ($1, '2026-11-03', -1, 'test')`, [appId])).rejects.toThrow(/check/i)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('is closed to client roles', async () => {
    const client = await (await getPostgresClient()).connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query<{ anon: boolean, authenticated: boolean, service: boolean, anon_fn: boolean, rls: boolean }>(`
        SELECT has_table_privilege('anon', 'public.daily_bandwidth_adjustment', 'SELECT') AS anon,
               has_table_privilege('authenticated', 'public.daily_bandwidth_adjustment', 'SELECT') AS authenticated,
               has_table_privilege('service_role', 'public.daily_bandwidth_adjustment', 'INSERT') AS service,
               has_function_privilege('anon', 'public.upsert_daily_bandwidth(jsonb)', 'EXECUTE') AS anon_fn,
               (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.daily_bandwidth_adjustment'::regclass) AS rls`)
      expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true, anon_fn: false, rls: true })
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })
})

describe('daily_bandwidth_adjustment concurrency', () => {
  it('a cron refresh started during a repair waits for it and keeps the committed floor', async () => {
    // Loads the local stack's URL into POSTGRES_URL.
    await getPostgresClient()
    const repair = new pg.Client({ connectionString: POSTGRES_URL })
    const cron = new pg.Client({ connectionString: POSTGRES_URL })
    await repair.connect()
    await cron.connect()
    const appId = `com.test.bandwidth.repair.lock.${randomUUID()}`
    try {
      // The repair (scripts/repair-files-bandwidth-history.ts applyRepair): exclusive lock, then floor + raised day.
      await repair.query('BEGIN')
      await repair.query('SELECT pg_catalog.pg_advisory_xact_lock($1)', [DAILY_BANDWIDTH_REPAIR_LOCK])
      await repair.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, date, repaired_bandwidth, source) VALUES ($1, '2026-11-01', 900, 'test')`, [appId])
      await repair.query(`INSERT INTO public.daily_bandwidth (app_id, date, bandwidth) VALUES ($1, '2026-11-01', 900)`, [appId])

      // The cron refresh starts while the repair is open, with a lower Analytics Engine total.
      let settled = false
      const refresh = upsertDailyBandwidth(cron, [{ app_id: appId, date: '2026-11-01', bandwidth: 100 }]).finally(() => {
        settled = true
      })
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(settled).toBe(false)

      await repair.query('COMMIT')
      await refresh
      const { rows } = await cron.query<{ bandwidth: string }>('SELECT bandwidth FROM public.daily_bandwidth WHERE app_id = $1 AND date = $2', [appId, '2026-11-01'])
      expect(Number(rows[0]?.bandwidth)).toBe(900)
    }
    finally {
      await repair.query('ROLLBACK').catch(() => undefined)
      await cron.query('DELETE FROM public.daily_bandwidth WHERE app_id = $1', [appId])
      await cron.query('DELETE FROM public.daily_bandwidth_adjustment WHERE app_id = $1', [appId])
      await repair.end()
      await cron.end()
    }
  })
})
