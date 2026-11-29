import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { upsertDailyBandwidth } from '../supabase/functions/_backend/utils/daily_bandwidth.ts'
import { getPostgresClient } from './test-utils.ts'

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
