import type { PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll, describe, expect, it } from 'vitest'
import { applyRepairBatch } from '../scripts/repair-files-bandwidth-history.ts'
import { upsertDailyBandwidth } from '../supabase/functions/_backend/utils/daily_bandwidth.ts'
import { getPostgresClient, POSTGRES_URL } from './test-utils.ts'

afterAll(async () => (await getPostgresClient()).end())

// Only the seeded user is reused (read only). Every test creates its own organization and app
// inside a transaction it rolls back, so the shared demo org's caches are never written.
const USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4097'
const ORG_INSERT = 'INSERT INTO public.orgs (id, created_by, name, management_email) VALUES ($1, $2, $3, $4)'
// A day no seed data uses, so org totals hold only this test's rows.
const DAY = '2001-01-01'

/** A dedicated organization and app for one test. */
async function createOrgAndApp(client: PoolClient | pg.Client, orgId: string, appId: string) {
  await client.query(ORG_INSERT, [orgId, USER_ID, `Bandwidth repair test ${orgId}`, 'test@capgo.app'])
  await client.query(`INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id) VALUES ($1, $2, '', 'Bandwidth repair', $3)`, [orgId, appId, USER_ID])
}

async function bandwidthOf(client: PoolClient | pg.Client, appId: string, date: string) {
  const { rows } = await client.query<{ bandwidth: string }>('SELECT bandwidth FROM public.daily_bandwidth WHERE app_id = $1 AND date = $2', [appId, date])
  return rows[0] ? Number(rows[0].bandwidth) : null
}

/** What the charts and /statistics read (get_app_metrics builds this cache). */
async function displayedBandwidth(client: PoolClient | pg.Client, orgId: string, appId: string) {
  const { rows } = await client.query<{ response: { app_id: string, date: string, bandwidth: number }[] }>('SELECT (public.seed_get_app_metrics_caches($1::uuid, $2::date, $2::date)).response AS response', [orgId, DAY])
  return rows[0]!.response.find(row => row.app_id === appId)?.bandwidth
}

/** What billing and limits read (get_total_metrics, plan usage, overage). */
async function billedBandwidth(client: PoolClient | pg.Client, orgId: string) {
  const { rows } = await client.query<{ bandwidth: string }>('SELECT (public.calculate_org_metrics_cache_entry($1::uuid, $2::date, $2::date)).bandwidth AS bandwidth', [orgId, DAY])
  return Number(rows[0]!.bandwidth)
}

describe('daily_bandwidth_adjustment (display only)', () => {
  it('shows the repair in dashboards and never in billing', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgId = randomUUID()
    const appId = `com.test.bandwidth.repair.${randomUUID()}`
    try {
      await client.query('BEGIN')
      await createOrgAndApp(client, orgId, appId)
      await upsertDailyBandwidth(client, [{ app_id: appId, date: DAY, bandwidth: 100 }])
      await client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $3, $2, 900, 'test')`, [appId, DAY, orgId])

      // The cron write keeps exactly what Analytics Engine counted, with a repair present.
      await upsertDailyBandwidth(client, [{ app_id: appId, date: DAY, bandwidth: 120 }])
      expect(await bandwidthOf(client, appId, DAY)).toBe(120)

      // Display: the larger of the counted day and its repaired total.
      expect(await displayedBandwidth(client, orgId, appId)).toBe(900)
      // Billing: daily_bandwidth only.
      expect(await billedBandwidth(client, orgId)).toBe(120)

      // A counted day above the repair shows as counted.
      await upsertDailyBandwidth(client, [{ app_id: appId, date: DAY, bandwidth: 1200 }])
      expect(await displayedBandwidth(client, orgId, appId)).toBe(1200)
      expect(await billedBandwidth(client, orgId)).toBe(1200)

      await expect(client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $2, '2001-01-02', -1, 'test')`, [appId, orgId])).rejects.toThrow(/check/i)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('shows a repaired day that has no counted row, still unbilled', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgId = randomUUID()
    const appId = `com.test.bandwidth.repair.${randomUUID()}`
    try {
      await client.query('BEGIN')
      await createOrgAndApp(client, orgId, appId)
      await client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $3, $2, 700, 'test')`, [appId, DAY, orgId])
      expect(await bandwidthOf(client, appId, DAY)).toBeNull()
      expect(await displayedBandwidth(client, orgId, appId)).toBe(700)
      expect(await billedBandwidth(client, orgId)).toBe(0)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('never shows a former owner\'s repair to an org that recreates the app_id', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgA = randomUUID()
    const orgB = randomUUID()
    const appId = `com.test.bandwidth.repair.recreated.${randomUUID()}`
    try {
      await client.query('BEGIN')
      // Org A owns the app and gets a repaired day.
      await createOrgAndApp(client, orgA, appId)
      await client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $2, $3, 900, 'test')`, [appId, orgA, DAY])
      expect(await displayedBandwidth(client, orgA, appId)).toBe(900)

      // A deletes the app; within the 35-day retention org B recreates the same app_id.
      await client.query('DELETE FROM public.apps WHERE app_id = $1', [appId])
      await client.query(`INSERT INTO public.deleted_apps (app_id, owner_org, deleted_at) SELECT $1::varchar, $2::uuid, now() WHERE NOT EXISTS (SELECT 1 FROM public.deleted_apps WHERE app_id = $1::varchar AND owner_org = $2::uuid)`, [appId, orgA])
      await createOrgAndApp(client, orgB, appId)

      // B's dashboard never shows A's repair; A still sees its own history of the deleted app.
      expect(await displayedBandwidth(client, orgB, appId)).toBe(0)
      expect(await displayedBandwidth(client, orgA, appId)).toBe(900)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('apply stores rows only for apps that still have an owner, and reports the rest', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgId = randomUUID()
    const appId = `com.test.bandwidth.repair.apply.${randomUUID()}`
    const ghostId = `com.test.bandwidth.repair.ghost.${randomUUID()}`
    try {
      await client.query('BEGIN')
      await createOrgAndApp(client, orgId, appId)
      const result = await applyRepairBatch(client, [
        { app_id: appId, owner_org: orgId, date: DAY, reconstructed: 900 },
        // Purged before the apply: no apps or deleted_apps row.
        { app_id: ghostId, owner_org: orgId, date: DAY, reconstructed: 500 },
      ])
      expect(result).toEqual({ written: 1, skipped: [{ app_id: ghostId, owner_org: orgId, date: DAY }] })
      const { rows } = await client.query<{ app_id: string, owner_org: string }>('SELECT app_id, owner_org FROM public.daily_bandwidth_adjustment WHERE app_id = ANY($1::varchar[])', [[appId, ghostId]])
      expect(rows).toEqual([{ app_id: appId, owner_org: orgId }])
      // Reapplying a lower value keeps the larger one.
      await applyRepairBatch(client, [{ app_id: appId, owner_org: orgId, date: DAY, reconstructed: 100 }])
      expect(await displayedBandwidth(client, orgId, appId)).toBe(900)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('apply after a recreation writes each org\'s repair under that org only', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgA = randomUUID()
    const orgB = randomUUID()
    const appId = `com.test.bandwidth.repair.reapplied.${randomUUID()}`
    try {
      await client.query('BEGIN')
      await createOrgAndApp(client, orgA, appId)
      await client.query('DELETE FROM public.apps WHERE app_id = $1::varchar', [appId])
      await client.query(`INSERT INTO public.deleted_apps (app_id, owner_org, deleted_at) SELECT $1::varchar, $2::uuid, now() WHERE NOT EXISTS (SELECT 1 FROM public.deleted_apps WHERE app_id = $1::varchar AND owner_org = $2::uuid)`, [appId, orgA])
      await createOrgAndApp(client, orgB, appId)
      // A's reads (on orgs/A paths) and B's (on orgs/B paths), applied after B recreated the app_id.
      const result = await applyRepairBatch(client, [
        { app_id: appId, owner_org: orgA, date: DAY, reconstructed: 700 },
        { app_id: appId, owner_org: orgB, date: DAY, reconstructed: 300 },
      ])
      expect(result).toEqual({ written: 2, skipped: [] })
      expect(await displayedBandwidth(client, orgA, appId)).toBe(700)
      expect(await displayedBandwidth(client, orgB, appId)).toBe(300)
      // An org that never owned the app_id gets nothing.
      const stranger = randomUUID()
      expect(await applyRepairBatch(client, [{ app_id: appId, owner_org: stranger, date: DAY, reconstructed: 999 }])).toEqual({ written: 0, skipped: [{ app_id: appId, owner_org: stranger, date: DAY }] })
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('purges the repair of a deleted app with its daily_bandwidth rows', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgId = randomUUID()
    const appId = `com.test.bandwidth.repair.deleted.${randomUUID()}`
    const count = async (table: string) => {
      const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM public.${table} WHERE app_id = $1`, [appId])
      return Number(rows[0]!.n)
    }
    try {
      await client.query('BEGIN')
      // An app deleted 40 days ago: past the 35-day billing retention (docs/billing-usage-retention.md).
      await client.query(ORG_INSERT, [orgId, USER_ID, `Bandwidth repair test ${orgId}`, 'test@capgo.app'])
      await client.query(`INSERT INTO public.deleted_apps (app_id, owner_org, deleted_at) VALUES ($1, $2, now() - interval '40 days')`, [appId, orgId])
      await upsertDailyBandwidth(client, [{ app_id: appId, date: DAY, bandwidth: 100 }])
      await client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $3, $2, 900, 'test')`, [appId, DAY, orgId])
      expect(await count('daily_bandwidth_adjustment')).toBe(1)

      await client.query('SELECT public.delete_old_deleted_apps()')
      expect(await count('daily_bandwidth')).toBe(0)
      expect(await count('daily_bandwidth_adjustment')).toBe(0)
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('keeps the repair while a deleted app is still retained', async () => {
    const client = await (await getPostgresClient()).connect()
    const orgId = randomUUID()
    const appId = `com.test.bandwidth.repair.recent.${randomUUID()}`
    try {
      await client.query('BEGIN')
      await client.query(ORG_INSERT, [orgId, USER_ID, `Bandwidth repair test ${orgId}`, 'test@capgo.app'])
      await client.query(`INSERT INTO public.deleted_apps (app_id, owner_org, deleted_at) VALUES ($1, $2, now() - interval '1 day')`, [appId, orgId])
      await client.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $3, $2, 900, 'test')`, [appId, DAY, orgId])
      await client.query('SELECT public.delete_old_deleted_apps()')
      const { rows } = await client.query('SELECT 1 FROM public.daily_bandwidth_adjustment WHERE app_id = $1', [appId])
      expect(rows).toHaveLength(1)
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
      const { rows } = await client.query<{ anon: boolean, authenticated: boolean, service: boolean, rls: boolean }>(`
        SELECT has_table_privilege('anon', 'public.daily_bandwidth_adjustment', 'SELECT') AS anon,
               has_table_privilege('authenticated', 'public.daily_bandwidth_adjustment', 'SELECT') AS authenticated,
               has_table_privilege('service_role', 'public.daily_bandwidth_adjustment', 'INSERT') AS service,
               (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.daily_bandwidth_adjustment'::regclass) AS rls`)
      expect(rows[0]).toEqual({ anon: false, authenticated: false, service: true, rls: true })
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })
})

describe('daily_bandwidth_adjustment concurrency', () => {
  it('a cron refresh during an open repair neither waits nor sees it, and billing never does', async () => {
    // Loads the local stack's URL into POSTGRES_URL.
    await getPostgresClient()
    const repair = new pg.Client({ connectionString: POSTGRES_URL })
    const cron = new pg.Client({ connectionString: POSTGRES_URL })
    await repair.connect()
    await cron.connect()
    const orgId = randomUUID()
    const appId = `com.test.bandwidth.repair.lock.${randomUUID()}`
    try {
      // The repair (applyRepair) writes daily_bandwidth_adjustment only, in an open transaction.
      await repair.query('BEGIN')
      await repair.query(`INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source) VALUES ($1, $3, $2, 900, 'test')`, [appId, DAY, orgId])

      // The cron write takes no lock the repair holds: it finishes while the repair is open.
      const started = Date.now()
      await upsertDailyBandwidth(cron, [{ app_id: appId, date: DAY, bandwidth: 100 }])
      expect(Date.now() - started).toBeLessThan(5_000)

      await repair.query('COMMIT')
      expect(await bandwidthOf(cron, appId, DAY)).toBe(100)
      // Read both sides with the app owned by a test org, in a transaction rolled back after.
      await cron.query('BEGIN')
      await createOrgAndApp(cron, orgId, appId)
      expect(await displayedBandwidth(cron, orgId, appId)).toBe(900)
      expect(await billedBandwidth(cron, orgId)).toBe(100)
      await cron.query('ROLLBACK')
    }
    finally {
      await repair.query('ROLLBACK').catch(() => undefined)
      await cron.query('ROLLBACK').catch(() => undefined)
      await cron.query('DELETE FROM public.daily_bandwidth WHERE app_id = $1', [appId])
      await cron.query('DELETE FROM public.daily_bandwidth_adjustment WHERE app_id = $1', [appId])
      await repair.end()
      await cron.end()
    }
  })
})
