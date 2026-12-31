import type { PoolClient } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { getPostgresClient } from './test-utils.ts'

afterAll(async () => (await getPostgresClient()).end())

// Only the seeded user is reused (read only). Every test creates its own
// organizations and apps inside a transaction it rolls back.
const USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4097'

interface QueuedJob {
  date: string
  apps: { app_id: string, owner_org: string }[]
  delaySeconds: number
  vtSecond: number
  vtEpoch: number
}

async function withTransaction(run: (client: PoolClient) => Promise<void>) {
  const client = await (await getPostgresClient()).connect()
  try {
    await client.query('BEGIN')
    // Rolled back: the test sees only its own jobs.
    await client.query('DELETE FROM pgmq.q_cron_bandwidth_zone')
    await run(client)
  }
  finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

async function createOrg(client: PoolClient) {
  const orgId = randomUUID()
  await client.query('INSERT INTO public.orgs (id, created_by, name, management_email) VALUES ($1, $2, $3, $4)', [orgId, USER_ID, `Zone bandwidth test ${orgId}`, 'test@capgo.app'])
  return orgId
}

async function createApp(client: PoolClient, orgId: string, appId: string) {
  await client.query(`INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id) VALUES ($1, $2, '', 'Zone bandwidth', $3)`, [orgId, appId, USER_ID])
}

async function queuedJobs(client: PoolClient): Promise<QueuedJob[]> {
  const { rows } = await client.query<{
    payload: { date: string, apps: QueuedJob['apps'] }
    function_name: string
    delay_seconds: number
    vt_second: number
    vt_epoch: number
  }>(
    `SELECT
       message->'payload' AS payload,
       message->>'function_name' AS function_name,
       EXTRACT(EPOCH FROM (vt - enqueued_at))::float AS delay_seconds,
       EXTRACT(SECOND FROM vt)::float AS vt_second,
       EXTRACT(EPOCH FROM vt)::float AS vt_epoch
     FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
  )
  for (const row of rows)
    expect(row.function_name).toBe('cron_bandwidth_zone')
  return rows.map(row => ({
    date: row.payload.date,
    apps: row.payload.apps,
    delaySeconds: row.delay_seconds,
    vtSecond: row.vt_second,
    vtEpoch: row.vt_epoch,
  }))
}

async function utcToday(client: PoolClient) {
  const { rows } = await client.query<{ today: string, hour: number }>(`SELECT (pg_catalog.timezone('UTC', now()))::date::text AS today, EXTRACT(HOUR FROM pg_catalog.timezone('UTC', now()))::int AS hour`)
  return rows[0]!
}

function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

describe('enqueue_zone_bandwidth_jobs', () => {
  it('queues one message per day and 40 apps, for the usage day and the next, 2 visible per minute aligned to minute boundaries', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      const day = addDays(today, -10)
      const orgId = await createOrg(client)
      const otherOrg = await createOrg(client)
      const prefix = `com.test.zonebw.${randomUUID().slice(0, 8)}`
      // 441 apps: 12 messages a day (24 total), spanning 12 two-message slots.
      const appIds = Array.from({ length: 441 }, (_, index) => `${prefix}.app${String(index).padStart(3, '0')}`)
      const last = appIds.at(-1)!
      await client.query(`INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id) SELECT $1, pg_catalog.unnest($2::varchar[]), '', 'Zone bandwidth', $3`, [orgId, appIds, USER_ID])
      await client.query(`INSERT INTO public.daily_mau (app_id, date, mau) SELECT pg_catalog.unnest($1::varchar[]), $2::date, 1`, [appIds.slice(0, -1), day])
      // The last app only has bandwidth, and a former owner (deleted_apps).
      await client.query('INSERT INTO public.daily_bandwidth (app_id, date, bandwidth) VALUES ($1, $2, 5)', [last, day])
      await client.query('INSERT INTO public.deleted_apps (app_id, owner_org) VALUES ($1, $2)', [last, otherOrg])
      // The 40th app also has a former owner: its two pairs sit on the 40-app boundary.
      const boundary = appIds[39]!
      await client.query('INSERT INTO public.deleted_apps (app_id, owner_org) VALUES ($1, $2)', [boundary, otherOrg])

      const { rows: [before] } = await client.query<{ before_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS before_epoch`,
      )
      const { rows } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $2::date) AS sent', [day, addDays(day, 2)])
      const jobs = await queuedJobs(client)
      expect(rows[0]!.sent).toBe(jobs.length)

      for (const date of [day, addDays(day, 1)]) {
        const ofDay = jobs.filter(job => job.date === date)
        const apps = ofDay.flatMap(job => job.apps)
        const distinctApps = (job: typeof ofDay[number]) => new Set(job.apps.map(app => app.app_id)).size
        // Chunks hold 40 apps (not pairs); every message but the last of a day is full.
        expect(ofDay.length).toBe(Math.ceil(new Set(apps.map(app => app.app_id)).size / 40))
        expect(ofDay.slice(0, -1).every(job => distinctApps(job) === 40)).toBe(true)
        expect(ofDay.every(job => distinctApps(job) <= 40)).toBe(true)
        // All owner pairs of an app are in one message: its job sums them before overwriting the day.
        for (const appId of [boundary, last])
          expect(ofDay.filter(job => job.apps.some(app => app.app_id === appId))).toHaveLength(1)
        // Every pair of ours once: the live apps plus the former owners of two of them.
        const ours = apps.filter(app => app.app_id.startsWith(prefix))
        expect(ours).toHaveLength(appIds.length + 2)
        expect(new Set(ours.map(app => `${app.owner_org}/${app.app_id}`)).size).toBe(appIds.length + 2)
        expect(ours.filter(app => app.app_id === last).map(app => app.owner_org).sort()).toEqual([orgId, otherOrg].sort())
        expect(ours.filter(app => app.app_id === boundary).map(app => app.owner_org).sort()).toEqual([orgId, otherOrg].sort())
      }
      // Only the usage day and the day after are candidates.
      expect(jobs.some(job => job.date !== day && job.date !== addDays(day, 1) && job.apps.some(app => app.app_id.startsWith(prefix)))).toBe(false)
      // 2 messages become visible per minute, aligned to minute boundaries.
      expect(jobs.length).toBeGreaterThanOrEqual(24)
      const slot0 = jobs.slice(0, 2)
      const slot1 = jobs.slice(2, 4)
      for (const job of slot0) {
        const immediateDelay = job.vtEpoch - before!.before_epoch
        expect(immediateDelay).toBeGreaterThanOrEqual(-1)
        expect(immediateDelay).toBeLessThanOrEqual(5)
      }

      const slot1Epochs = slot1.map(job => job.vtEpoch)
      expect(Math.max(...slot1Epochs) - Math.min(...slot1Epochs)).toBeLessThanOrEqual(1)
      for (const job of slot1) {
        const slot1Delay = job.vtEpoch - before!.before_epoch
        expect(slot1Delay).toBeGreaterThanOrEqual(9)
        expect(slot1Delay).toBeLessThanOrEqual(75)
        expect(job.vtSecond >= 58 || job.vtSecond <= 2).toBe(true)
      }

      const slot1Epoch = slot1[0]!.vtEpoch
      for (let slot = 2; slot < Math.ceil(jobs.length / 2); slot++) {
        for (const job of jobs.slice(slot * 2, slot * 2 + 2)) {
          expect(job.vtSecond >= 58 || job.vtSecond <= 2).toBe(true)
          expect(Math.abs((job.vtEpoch - slot1Epoch) - (slot - 1) * 60)).toBeLessThanOrEqual(2)
        }
      }
    })
  })

  it('appends new jobs strictly after pre-existing parked unread messages', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      const day = addDays(today, -12)
      const orgId = await createOrg(client)
      const prefix = `com.test.zonebw.append.${randomUUID().slice(0, 8)}`
      const appIds = Array.from({ length: 200 }, (_, index) => `${prefix}.app${String(index).padStart(3, '0')}`)
      await client.query(`INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id) SELECT $1, pg_catalog.unnest($2::varchar[]), '', 'Zone bandwidth', $3`, [orgId, appIds, USER_ID])
      await client.query(`INSERT INTO public.daily_mau (app_id, date, mau) SELECT pg_catalog.unnest($1::varchar[]), $2::date, 1`, [appIds, day])

      const { rows: [sent] } = await client.query<{ msg_id: string }>(
        `SELECT pgmq.send(
           'cron_bandwidth_zone',
           pg_catalog.jsonb_build_object(
             'function_name', 'cron_bandwidth_zone',
             'function_type', 'cloudflare',
             'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb)
           ),
           1200
         )::text AS msg_id`,
        [addDays(day, -30)],
      )
      const { rows: [parked] } = await client.query<{ vt_epoch: number, expected_start_epoch: number }>(
        `SELECT
           EXTRACT(EPOCH FROM q.vt)::float AS vt_epoch,
           EXTRACT(EPOCH FROM (pg_catalog.date_trunc('minute', q.vt + INTERVAL '10 seconds') + INTERVAL '1 minute'))::float AS expected_start_epoch
         FROM pgmq.q_cron_bandwidth_zone q
         WHERE q.msg_id = $1::bigint`,
        [sent!.msg_id],
      )

      const { rows } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $2::date) AS sent', [day, addDays(day, 1)])
      const newJobs = (await queuedJobs(client)).filter(job => job.date === day)
      expect(newJobs.length).toBeGreaterThanOrEqual(5)
      expect(rows[0]!.sent).toBe(newJobs.length)
      for (let i = 0; i < newJobs.length; i++) {
        const slot = Math.floor(i / 2)
        expect(newJobs[i]!.vtEpoch).toBeGreaterThan(parked!.vt_epoch)
        expect(newJobs[i]!.vtSecond >= 58 || newJobs[i]!.vtSecond <= 2).toBe(true)
        expect(Math.abs(newJobs[i]!.vtEpoch - (parked!.expected_start_epoch + slot * 60))).toBeLessThanOrEqual(2)
      }
    })
  })

  it('hourly run goes ahead of parked historical backfill, slides it forward, and defers behind overdue unread messages', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      const orgId = await createOrg(client)
      const appId = `com.test.zonebw.hourly.${randomUUID().slice(0, 8)}`
      await createApp(client, orgId, appId)
      await client.query(`INSERT INTO public.daily_mau (app_id, date, mau) VALUES ($1, $2::date, 1)`, [appId, today])

      const { rows: [backfillSent] } = await client.query<{ msg_id: string }>(
        `SELECT pgmq.send(
           'cron_bandwidth_zone',
           pg_catalog.jsonb_build_object(
             'function_name', 'cron_bandwidth_zone',
             'function_type', 'cloudflare',
             'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb)
           ),
           1200
         )::text AS msg_id`,
        [addDays(today, -30)],
      )
      const { rows: [backfillBefore] } = await client.query<{ vt_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM vt)::float AS vt_epoch FROM pgmq.q_cron_bandwidth_zone WHERE msg_id = $1::bigint`,
        [backfillSent!.msg_id],
      )
      const { rows: [beforeHourly] } = await client.query<{ before_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS before_epoch`,
      )
      const { rows: [hourlyResult] } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(hourlyResult!.sent).toBeGreaterThanOrEqual(1)

      const todayJobs = (await queuedJobs(client)).filter(job => job.date === today)
      expect(todayJobs.length).toBeGreaterThanOrEqual(1)
      expect(todayJobs[0]!.vtEpoch - beforeHourly!.before_epoch).toBeGreaterThanOrEqual(-1)
      expect(todayJobs[0]!.vtEpoch - beforeHourly!.before_epoch).toBeLessThanOrEqual(5)

      const { rows: [backfillAfter] } = await client.query<{ vt_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM vt)::float AS vt_epoch FROM pgmq.q_cron_bandwidth_zone WHERE msg_id = $1::bigint`,
        [backfillSent!.msg_id],
      )
      const expectedShiftSeconds = Math.ceil(hourlyResult!.sent / 2) * 60
      expect(Math.abs((backfillAfter!.vt_epoch - backfillBefore!.vt_epoch) - expectedShiftSeconds)).toBeLessThanOrEqual(2)

      // Re-run backfill on today (backfill: true) + delayed historical retry (read_ct = 1, +300s):
      // hourly still queues non-backfill today immediately and shifts backfill & delayed retry forward.
      await client.query(`DELETE FROM pgmq.q_cron_bandwidth_zone`)
      const { rows: [seeded] } = await client.query<{ today_backfill_id: string, delayed_retry_id: string }>(
        `SELECT
           pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)), 1200)::text AS today_backfill_id,
           pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $2::text, 'apps', '[]'::jsonb, 'backfill', true)), 300)::text AS delayed_retry_id`,
        [today, addDays(today, -30)],
      )
      await client.query(`UPDATE pgmq.q_cron_bandwidth_zone SET read_ct = 1 WHERE msg_id = $1::bigint`, [seeded!.delayed_retry_id])
      const { rows: beforeRows } = await client.query<{ msg_id: string, vt_epoch: number }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const vtBeforeById = new Map(beforeRows.map(row => [row.msg_id, row.vt_epoch]))

      const { rows: [beforeRerunHourly] } = await client.query<{ before_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS before_epoch`,
      )
      const { rows: [rerunHourly] } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(rerunHourly!.sent).toBeGreaterThanOrEqual(1)

      const { rows: afterRows } = await client.query<{ msg_id: string, vt_epoch: number, date: string, backfill: boolean }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch, message->'payload'->>'date' AS date, COALESCE((message->'payload'->>'backfill')::boolean, false) AS backfill
         FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const freshToday = afterRows.find(row => row.date === today && !row.backfill)
      expect(freshToday).toBeDefined()
      expect(freshToday!.vt_epoch - beforeRerunHourly!.before_epoch).toBeGreaterThanOrEqual(-1)
      expect(freshToday!.vt_epoch - beforeRerunHourly!.before_epoch).toBeLessThanOrEqual(5)

      const shiftSec = Math.ceil(rerunHourly!.sent / 2) * 60
      const todayBackfillAfter = afterRows.find(row => row.msg_id === seeded!.today_backfill_id)!
      const delayedRetryAfter = afterRows.find(row => row.msg_id === seeded!.delayed_retry_id)!
      expect(Math.abs((todayBackfillAfter.vt_epoch - vtBeforeById.get(seeded!.today_backfill_id)!) - shiftSec)).toBeLessThanOrEqual(2)
      expect(Math.abs((delayedRetryAfter.vt_epoch - vtBeforeById.get(seeded!.delayed_retry_id)!) - shiftSec)).toBeLessThanOrEqual(2)

      // With a previously read message due within 150s (near_retry_id, read_ct = 1, +90s)
      // alongside same-day backfill (+1200s) and delayed retry (+300s): near_retry_id's
      // vt stays unchanged, hourly reserves capacity past it on a minute boundary, and
      // backfill & delayed retry still shift forward.
      await client.query(`DELETE FROM pgmq.q_cron_bandwidth_zone`)
      const { rows: [nearSeeded] } = await client.query<{ today_backfill_id: string, delayed_retry_id: string, near_retry_id: string }>(
        `SELECT
           pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)), 1200)::text AS today_backfill_id,
           pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $2::text, 'apps', '[]'::jsonb, 'backfill', true)), 300)::text AS delayed_retry_id,
           pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $2::text, 'apps', '[]'::jsonb, 'backfill', true)), 90)::text AS near_retry_id`,
        [today, addDays(today, -30)],
      )
      await client.query(`UPDATE pgmq.q_cron_bandwidth_zone SET read_ct = 1 WHERE msg_id IN ($1::bigint, $2::bigint)`, [nearSeeded!.delayed_retry_id, nearSeeded!.near_retry_id])
      const { rows: nearBeforeRows } = await client.query<{ msg_id: string, vt_epoch: number }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const nearVtBeforeById = new Map(nearBeforeRows.map(row => [row.msg_id, row.vt_epoch]))

      const { rows: [nearHourly] } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(nearHourly!.sent).toBeGreaterThanOrEqual(1)

      const { rows: nearAfterRows } = await client.query<{ msg_id: string, vt_epoch: number, vt_second: number, date: string, backfill: boolean }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch, EXTRACT(SECOND FROM vt)::float AS vt_second, message->'payload'->>'date' AS date, COALESCE((message->'payload'->>'backfill')::boolean, false) AS backfill
         FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const nearRetryBefore = nearVtBeforeById.get(nearSeeded!.near_retry_id)!
      const nearFreshToday = nearAfterRows.find(row => row.date === today && !row.backfill)
      expect(nearFreshToday).toBeDefined()
      expect(nearFreshToday!.vt_epoch - nearRetryBefore).toBeGreaterThanOrEqual(60)
      expect(nearFreshToday!.vt_epoch - nearRetryBefore).toBeLessThanOrEqual(135)
      expect(nearFreshToday!.vt_second >= 58 || nearFreshToday!.vt_second <= 2).toBe(true)

      const nearShiftSec = Math.ceil(nearHourly!.sent / 2) * 60
      expect(Math.abs((nearAfterRows.find(row => row.msg_id === nearSeeded!.today_backfill_id)!.vt_epoch - nearVtBeforeById.get(nearSeeded!.today_backfill_id)!) - nearShiftSec)).toBeLessThanOrEqual(2)
      expect(Math.abs((nearAfterRows.find(row => row.msg_id === nearSeeded!.delayed_retry_id)!.vt_epoch - nearVtBeforeById.get(nearSeeded!.delayed_retry_id)!) - nearShiftSec)).toBeLessThanOrEqual(2)
      expect(nearAfterRows.find(row => row.msg_id === nearSeeded!.near_retry_id)!.vt_epoch).toBe(nearRetryBefore)

      // With 4 near retries (+85s, +145s) pushing start_minute forward, a delayed
      // backfill retry due at start_minute - 35s (> 150s remaining) slides forward
      // instead of sharing start_minute with two new hourly jobs.
      await client.query(`DELETE FROM pgmq.q_cron_bandwidth_zone`)
      const { rows: near85 } = await client.query<{ msg_id: string }>(
        `SELECT send_batch::text AS msg_id FROM pgmq.send_batch(
           'cron_bandwidth_zone',
           ARRAY[
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)),
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true))
           ],
           85
         )`,
        [addDays(today, -30)],
      )
      const { rows: near145 } = await client.query<{ msg_id: string }>(
        `SELECT send_batch::text AS msg_id FROM pgmq.send_batch(
           'cron_bandwidth_zone',
           ARRAY[
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)),
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true))
           ],
           145
         )`,
        [addDays(today, -30)],
      )
      const nearIds = [...near85, ...near145].map(row => row.msg_id)
      expect(nearIds).toHaveLength(4)
      const { rows: [expectedStart] } = await client.query<{ expected_start_epoch: number, delay_seconds: number }>(
        `WITH calc AS (
           SELECT (
             CASE
               WHEN pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') = max_vt + INTERVAL '10 seconds'
               THEN max_vt + INTERVAL '10 seconds'
               ELSE pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') + INTERVAL '1 minute'
             END
           ) + INTERVAL '2 minutes' AS expected_start_minute
           FROM (SELECT pg_catalog.max(vt) AS max_vt FROM pgmq.q_cron_bandwidth_zone) AS sub
         )
         SELECT
           EXTRACT(EPOCH FROM expected_start_minute)::float AS expected_start_epoch,
           GREATEST(160, pg_catalog.floor(EXTRACT(EPOCH FROM (expected_start_minute - INTERVAL '35 seconds' - pg_catalog.clock_timestamp())))::integer) AS delay_seconds
         FROM calc`,
      )
      const { rows: [startMinDelayed] } = await client.query<{ delayed_id: string }>(
        `SELECT pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)), $2::integer)::text AS delayed_id`,
        [addDays(today, -30), expectedStart!.delay_seconds],
      )
      await client.query(`UPDATE pgmq.q_cron_bandwidth_zone SET read_ct = 1`)
      const { rows: startMinBeforeRows } = await client.query<{ msg_id: string, vt_epoch: number }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const startMinVtBefore = new Map(startMinBeforeRows.map(row => [row.msg_id, row.vt_epoch]))

      const { rows: [startMinHourly] } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(startMinHourly!.sent).toBeGreaterThanOrEqual(1)

      const { rows: startMinAfterRows } = await client.query<{ msg_id: string, vt_epoch: number, date: string, backfill: boolean }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch, message->'payload'->>'date' AS date, COALESCE((message->'payload'->>'backfill')::boolean, false) AS backfill
         FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const startMinFreshToday = startMinAfterRows.find(row => row.date === today && !row.backfill)
      expect(startMinFreshToday).toBeDefined()
      expect(Math.abs(startMinFreshToday!.vt_epoch - expectedStart!.expected_start_epoch)).toBeLessThanOrEqual(2)

      for (const nearId of nearIds) {
        expect(startMinAfterRows.find(row => row.msg_id === nearId)!.vt_epoch).toBe(startMinVtBefore.get(nearId))
      }
      const startMinShiftSec = Math.ceil(startMinHourly!.sent / 2) * 60
      expect(Math.abs((startMinAfterRows.find(row => row.msg_id === startMinDelayed!.delayed_id)!.vt_epoch - startMinVtBefore.get(startMinDelayed!.delayed_id)!) - startMinShiftSec)).toBeLessThanOrEqual(2)

      // Unread historical backfills sitting at near_tick shift around reserved near
      // retries (+90s) AND the hourly slot instead of colliding with either.
      await client.query(`DELETE FROM pgmq.q_cron_bandwidth_zone`)
      const { rows: preStartNear } = await client.query<{ msg_id: string }>(
        `SELECT send_batch::text AS msg_id FROM pgmq.send_batch(
           'cron_bandwidth_zone',
           ARRAY[
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)),
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true))
           ],
           90
         )`,
        [addDays(today, -30)],
      )
      expect(preStartNear).toHaveLength(2)
      await client.query(`UPDATE pgmq.q_cron_bandwidth_zone SET read_ct = 1`)

      const { rows: [nearTickRow] } = await client.query<{ near_tick_epoch: number, delay_seconds: number }>(
        `WITH calc AS (
           SELECT
             CASE
               WHEN pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') = max_vt + INTERVAL '10 seconds'
               THEN max_vt + INTERVAL '10 seconds'
               ELSE pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') + INTERVAL '1 minute'
             END AS near_tick
           FROM (SELECT pg_catalog.max(vt) AS max_vt FROM pgmq.q_cron_bandwidth_zone) AS sub
         )
         SELECT
           EXTRACT(EPOCH FROM near_tick)::float AS near_tick_epoch,
           pg_catalog.floor(EXTRACT(EPOCH FROM (near_tick - pg_catalog.clock_timestamp())))::integer AS delay_seconds
         FROM calc`,
      )
      const { rows: preStartBackfill } = await client.query<{ msg_id: string }>(
        `SELECT send_batch::text AS msg_id FROM pgmq.send_batch(
           'cron_bandwidth_zone',
           ARRAY[
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true)),
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', $1::text, 'apps', '[]'::jsonb, 'backfill', true))
           ],
           $2::integer
         )`,
        [addDays(today, -30), nearTickRow!.delay_seconds],
      )
      expect(preStartBackfill).toHaveLength(2)

      const { rows: preStartBeforeRows } = await client.query<{ msg_id: string, vt_epoch: number }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const preStartVtBefore = new Map(preStartBeforeRows.map(row => [row.msg_id, row.vt_epoch]))

      const { rows: [preStartHourly] } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(preStartHourly!.sent).toBeGreaterThanOrEqual(1)

      const { rows: preStartAfterRows } = await client.query<{ msg_id: string, vt_epoch: number, date: string, backfill: boolean }>(
        `SELECT msg_id::text, EXTRACT(EPOCH FROM vt)::float AS vt_epoch, message->'payload'->>'date' AS date, COALESCE((message->'payload'->>'backfill')::boolean, false) AS backfill
         FROM pgmq.q_cron_bandwidth_zone ORDER BY msg_id`,
      )
      const preStartFreshToday = preStartAfterRows.find(row => row.date === today && !row.backfill)
      expect(preStartFreshToday).toBeDefined()
      expect(Math.abs(preStartFreshToday!.vt_epoch - (nearTickRow!.near_tick_epoch + 60))).toBeLessThanOrEqual(2)

      for (const row of preStartNear) {
        expect(preStartAfterRows.find(r => r.msg_id === row.msg_id)!.vt_epoch).toBe(preStartVtBefore.get(row.msg_id))
      }
      const expectedPreStartShift = (1 + Math.ceil(preStartHourly!.sent / 2)) * 60
      for (const row of preStartBackfill) {
        const afterVt = preStartAfterRows.find(r => r.msg_id === row.msg_id)!.vt_epoch
        expect(afterVt).toBeGreaterThanOrEqual(preStartFreshToday!.vt_epoch + 55)
        expect(Math.abs((afterVt - preStartVtBefore.get(row.msg_id)!) - expectedPreStartShift)).toBeLessThanOrEqual(2)
      }

      // Overdue unread messages defer newly enqueued explicit backfill slots.
      await client.query(`DELETE FROM pgmq.q_cron_bandwidth_zone`)
      await client.query(
        `SELECT pgmq.send_batch(
           'cron_bandwidth_zone',
           ARRAY[
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', '2026-01-01', 'apps', '[]'::jsonb)),
             pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', '2026-01-02', 'apps', '[]'::jsonb))
           ],
           -120
         )`,
      )
      const day = addDays(today, -15)
      await client.query(`INSERT INTO public.daily_mau (app_id, date, mau) VALUES ($1, $2::date, 1)`, [appId, day])
      const { rows: [beforeOverdue] } = await client.query<{ before_epoch: number }>(
        `SELECT EXTRACT(EPOCH FROM pg_catalog.clock_timestamp())::float AS before_epoch`,
      )
      await client.query('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $2::date)', [day, addDays(day, 1)])
      const deferred = (await queuedJobs(client)).filter(job => job.date === day)
      expect(deferred.length).toBeGreaterThanOrEqual(1)
      expect(deferred[0]!.vtEpoch - beforeOverdue!.before_epoch).toBeGreaterThanOrEqual(9)
      expect(deferred[0]!.vtSecond >= 58 || deferred[0]!.vtSecond <= 2).toBe(true)
    })
  })

  it('queues the former owners of a transferred app with its current owner, in one message', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      const day = addDays(today, -5)
      const orgId = await createOrg(client)
      const formerOrg = await createOrg(client)
      const appId = `com.test.zonebw.transfer.${randomUUID().slice(0, 8)}`
      const history = [{ transferred_from: formerOrg, transferred_to: orgId, transferred_at: new Date().toISOString(), initiated_by: USER_ID }, { transferred_from: 'not-a-uuid' }]
      await client.query(`INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id, transfer_history) VALUES ($1, $2, '', 'Zone bandwidth', $3, $4::jsonb[])`, [orgId, appId, USER_ID, history.map(entry => JSON.stringify(entry))])
      await client.query('INSERT INTO public.daily_mau (app_id, date, mau) VALUES ($1, $2, 1)', [appId, day])

      await client.query('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $2::date)', [day, addDays(day, 1)])
      const withApp = (await queuedJobs(client)).filter(job => job.date === day && job.apps.some(app => app.app_id === appId))
      expect(withApp).toHaveLength(1)
      expect(withApp[0]!.apps.filter(app => app.app_id === appId).map(app => app.owner_org).sort()).toEqual([orgId, formerOrg].sort())
    })
  })

  it('queues the former owners of a deleted app from deleted_apps.transfer_history', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      const day = addDays(today, -5)
      const lastOrg = await createOrg(client)
      const formerOrg = await createOrg(client)
      const appId = `com.test.zonebw.deleted.${randomUUID().slice(0, 8)}`
      const history = [JSON.stringify({ transferred_from: formerOrg, transferred_to: lastOrg })]
      await client.query('INSERT INTO public.deleted_apps (app_id, owner_org, transfer_history) VALUES ($1, $2, $3::jsonb[])', [appId, lastOrg, history])
      await client.query('INSERT INTO public.daily_bandwidth (app_id, date, bandwidth) VALUES ($1, $2, 5)', [appId, day])

      await client.query('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $2::date)', [day, addDays(day, 1)])
      const withApp = (await queuedJobs(client)).filter(job => job.date === day && job.apps.some(app => app.app_id === appId))
      expect(withApp).toHaveLength(1)
      expect(withApp[0]!.apps.filter(app => app.app_id === appId).map(app => app.owner_org).sort()).toEqual([lastOrg, formerOrg].sort())
    })
  })

  it('backfills only the last 90 days and nothing past today', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      const orgId = await createOrg(client)
      const appId = `com.test.zonebw.${randomUUID().slice(0, 8)}`
      await createApp(client, orgId, appId)
      await client.query(`INSERT INTO public.daily_mau (app_id, date, mau) VALUES ($1, $2, 1), ($1, $3, 1), ($1, $4, 1)`, [appId, addDays(today, -120), addDays(today, -90), today])
      await client.query('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $2::date)', [addDays(today, -200), addDays(today, 30)])
      const dates = (await queuedJobs(client)).filter(job => job.apps.some(app => app.app_id === appId)).map(job => job.date).sort()
      expect(dates).toEqual([addDays(today, -90), addDays(today, -89), today])

      const { rows } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs($1::date, $1::date) AS sent', [today])
      expect(rows[0]!.sent).toBe(0)
      await expect(client.query('SELECT public.enqueue_zone_bandwidth_jobs($1::date)', [today])).rejects.toThrow(/both p_from and p_to/)
    })
  })

  it('hourly: queues today, yesterday too during hours 0-2 UTC, and skips days still queued', async () => {
    await withTransaction(async (client) => {
      const { today, hour } = await utcToday(client)
      const orgId = await createOrg(client)
      const appId = `com.test.zonebw.${randomUUID().slice(0, 8)}`
      await createApp(client, orgId, appId)
      await client.query(`INSERT INTO public.daily_mau (app_id, date, mau) VALUES ($1, $2, 1), ($1, $3, 1)`, [appId, addDays(today, -1), today])

      await client.query('SELECT public.enqueue_zone_bandwidth_jobs()')
      const dates = [...new Set((await queuedJobs(client)).map(job => job.date))].sort()
      expect(dates).toEqual(hour < 3 ? [addDays(today, -1), today] : [today])

      const { rows } = await client.query<{ sent: number }>('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(rows[0]!.sent).toBe(0)
    })
  })

  it('skips owner and usage tables when retries cover every hourly day', async () => {
    await withTransaction(async (client) => {
      const { today } = await utcToday(client)
      await client.query(`
        INSERT INTO pgmq.q_cron_bandwidth_zone (vt, read_ct, message)
        SELECT now() + interval '5 minutes', 2,
          jsonb_build_object('payload', jsonb_build_object('date', day))
        FROM unnest($1::text[]) AS dates(day)
      `, [[today, addDays(today, -1)]])

      const { rows } = await client.query('SELECT public.enqueue_zone_bandwidth_jobs() AS sent')
      expect(rows[0]!.sent).toBe(0)
      // Even a read takes a relation lock until this transaction ends.
      const locks = await client.query(`
        SELECT relation::regclass FROM pg_catalog.pg_locks
        WHERE pid = pg_backend_pid() AND relation IN (
          'public.apps'::regclass, 'public.deleted_apps'::regclass,
          'public.daily_mau'::regclass, 'public.daily_bandwidth'::regclass
        )
      `)
      expect(locks.rows).toEqual([])
    })
  })

  it.each(['01:07', '05:07'])('still queues today alongside duplicate yesterday jobs and a same-day backfill at %s UTC', async (time) => {
    await withTransaction(async (client) => {
      // Give only this transaction's copy of the installed producer a fixed clock.
      const { rows: [producer] } = await client.query<{ definition: string }>(`
        SELECT pg_catalog.pg_get_functiondef('public.enqueue_zone_bandwidth_jobs(date,date)'::regprocedure) AS definition
      `)
      await client.query(producer!.definition
        .replace('public.enqueue_zone_bandwidth_jobs(', 'pg_temp.enqueue_zone_bandwidth_jobs(test_now timestamptz, ')
        .replaceAll('pg_catalog.now()', 'test_now'))

      const today = '2026-03-10'
      const yesterday = addDays(today, -1)
      const enqueue = () => client.query('SELECT pg_temp.enqueue_zone_bandwidth_jobs($1)', [`${today}T${time}:00Z`])
      const appId = `com.test.zonebw.${randomUUID().slice(0, 8)}`
      await createApp(client, await createOrg(client), appId)
      // Yesterday's usage makes this app eligible on both days.
      await client.query('INSERT INTO public.daily_mau (app_id, date, mau) VALUES ($1, $2, 1)', [appId, yesterday])
      await client.query(`
        INSERT INTO pgmq.q_cron_bandwidth_zone (vt, message)
        SELECT now(), jsonb_build_object('payload', jsonb_build_object('date', day, 'backfill', day = $1))
        FROM unnest($2::text[]) AS dates(day)
      `, [today, [yesterday, yesterday, today]])

      const appJobs = () => client.query(`
        SELECT message->'payload'->>'date' AS day FROM pgmq.q_cron_bandwidth_zone
        WHERE message->'payload'->'apps' @> jsonb_build_array(jsonb_build_object('app_id', $1::text))
        ORDER BY day
      `, [appId])
      await enqueue()
      expect((await appJobs()).rows).toEqual([{ day: today }])

      // Once yesterday drains, only the early run should enqueue it again.
      await client.query("DELETE FROM pgmq.q_cron_bandwidth_zone WHERE message->'payload'->>'date' = $1", [yesterday])
      await enqueue()
      expect((await appJobs()).rows).toEqual(time === '01:07' ? [{ day: yesterday }, { day: today }] : [{ day: today }])
    })
  })

  it('is callable by service_role only', async () => {
    const client = await (await getPostgresClient()).connect()
    try {
      const { rows } = await client.query<{ anon: boolean, authenticated: boolean, service_role: boolean }>(`SELECT
        has_function_privilege('anon', 'public.enqueue_zone_bandwidth_jobs(date, date)', 'EXECUTE') AS anon,
        has_function_privilege('authenticated', 'public.enqueue_zone_bandwidth_jobs(date, date)', 'EXECUTE') AS authenticated,
        has_function_privilege('service_role', 'public.enqueue_zone_bandwidth_jobs(date, date)', 'EXECUTE') AS service_role`)
      expect(rows[0]).toEqual({ anon: false, authenticated: false, service_role: true })
    }
    finally {
      client.release()
    }
  })

  it('registers the hourly producer and the queue processor', async () => {
    const client = await (await getPostgresClient()).connect()
    try {
      const { rows } = await client.query<{ name: string, task_type: string, target: string, hour_interval: number | null, run_at_minute: number | null, minute_interval: number | null, batch_size: number | null }>(
        `SELECT name, task_type::text, target, hour_interval, run_at_minute, minute_interval, batch_size FROM public.cron_tasks WHERE name IN ('zone_bandwidth', 'zone_bandwidth_queue') ORDER BY name`,
      )
      expect(rows).toEqual([
        { name: 'zone_bandwidth', task_type: 'function', target: 'public.enqueue_zone_bandwidth_jobs()', hour_interval: 1, run_at_minute: 7, minute_interval: null, batch_size: null },
        { name: 'zone_bandwidth_queue', task_type: 'function', target: 'public.wake_cron_bandwidth_zone_queue()', hour_interval: null, run_at_minute: null, minute_interval: 1, batch_size: 2 },
      ])
    }
    finally {
      client.release()
    }
  })

  const jobMessage = {
    function_name: 'cron_bandwidth_zone',
    function_type: 'cloudflare',
    payload: { date: '2026-11-28', apps: [{ app_id: 'com.a.app', owner_org: '046a36ac-e03c-4590-9257-bd6c9dba9ee8' }] },
  }

  it('wake_cron_bandwidth_zone_queue dispatches once with batch_size from cron_tasks', async () => {
    await withTransaction(async (client) => {
      await client.query(
        `SELECT pgmq.send_batch('cron_bandwidth_zone', ARRAY(SELECT $1::jsonb FROM generate_series(1, 12)), 0)`,
        [JSON.stringify(jobMessage)],
      )
      await client.query(`DELETE FROM public.http_dispatch_outbox`)
      await client.query(`SELECT public.wake_cron_bandwidth_zone_queue()`)
      const { rows } = await client.query<{ calls: number, body: { batch_size: number, queue_name: string } }>(
        `SELECT calls, body FROM public.http_dispatch_outbox WHERE target = 'cron_bandwidth_zone'`,
      )
      expect(rows).toHaveLength(1)
      expect(rows[0]!.calls).toBe(1)
      expect(rows[0]!.body.queue_name).toBe('cron_bandwidth_zone')
      expect(rows[0]!.body.batch_size).toBe(2)
    })
  })

  it('delays budget-depleted retries at least 300 seconds', async () => {
    await withTransaction(async (client) => {
      const { rows } = await client.query<{ msg_id: string }>(
        `SELECT pgmq.send('cron_bandwidth_zone', $1::jsonb, 0)::text AS msg_id`,
        [JSON.stringify(jobMessage)],
      )
      const msgId = Number(rows[0]!.msg_id)
      await client.query(`SELECT public.delay_cron_bandwidth_zone_queue_messages($1::bigint[], 300)`, [[msgId]])
      const { rows: vtRows } = await client.query<{ delay_seconds: number }>(
        `SELECT EXTRACT(EPOCH FROM (vt - pg_catalog.clock_timestamp()))::int AS delay_seconds FROM pgmq.q_cron_bandwidth_zone WHERE msg_id = $1`,
        [msgId],
      )
      expect(vtRows[0]!.delay_seconds).toBeGreaterThanOrEqual(299)
    })
  })
})

describe('daily_bandwidth_adjustment removal', () => {
  it('drops the table; dashboards read daily_bandwidth again', async () => {
    await withTransaction(async (client) => {
      const { rows: [table] } = await client.query<{ exists: boolean }>(`SELECT to_regclass('public.daily_bandwidth_adjustment') IS NOT NULL AS exists`)
      expect(table!.exists).toBe(false)
      const orgId = await createOrg(client)
      const appId = `com.test.zonebw.${randomUUID().slice(0, 8)}`
      await createApp(client, orgId, appId)
      await client.query(`INSERT INTO public.daily_bandwidth (app_id, date, bandwidth) VALUES ($1, '2001-01-01', 1234)`, [appId])
      const { rows } = await client.query<{ response: { app_id: string, bandwidth: number }[] }>(`SELECT (public.seed_get_app_metrics_caches($1::uuid, '2001-01-01', '2001-01-01')).response AS response`, [orgId])
      expect(rows[0]!.response.find(row => row.app_id === appId)?.bandwidth).toBe(1234)
      // The purge no longer references the dropped table.
      await client.query(`INSERT INTO public.deleted_apps (app_id, owner_org, deleted_at) VALUES ($1, $2, now() - interval '40 days')`, [`${appId}.gone`, orgId])
      await client.query(`INSERT INTO public.daily_bandwidth (app_id, date, bandwidth) VALUES ($1, '2001-01-01', 1)`, [`${appId}.gone`])
      await client.query('SELECT public.delete_old_deleted_apps()')
      const { rows: left } = await client.query('SELECT 1 FROM public.daily_bandwidth WHERE app_id = $1', [`${appId}.gone`])
      expect(left).toHaveLength(0)
    })
  })
})
