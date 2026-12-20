import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  executeSQL,
  getPostgresClient,
  ORG_ID_CRON_QUEUE,
  resetAndSeedAppData,
  resetAndSeedAppDataStats,
  resetAppData,
  resetAppDataStats,
  STRIPE_CUSTOMER_ID_CRON_QUEUE,
  TEST_EMAIL,
  USER_ID,
} from './test-utils.ts'

const processCronAppId = `com.cron.queue.${randomUUID().slice(0, 8)}`

async function clearCronStatAppMessages(appId: string) {
  await executeSQL(`DELETE FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $1`, [appId])
}

async function getCronStatAppMessages(appId: string) {
  return executeSQL(
    `SELECT message FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $1 ORDER BY msg_id DESC`,
    [appId],
  )
}

describe('cron_stat_app queue resilience', () => {
  beforeAll(async () => {
    await resetAndSeedAppData(processCronAppId, {
      orgId: ORG_ID_CRON_QUEUE,
      stripeCustomerId: STRIPE_CUSTOMER_ID_CRON_QUEUE,
    })
    await resetAndSeedAppDataStats(processCronAppId)
  })

  afterAll(async () => {
    await clearCronStatAppMessages(processCronAppId)
    await resetAppData(processCronAppId)
    await resetAppDataStats(processCronAppId)
  })

  it('process_cron_stats_jobs still queues active apps when first-seen MAU leaves daily_mau quiet', async () => {
    await clearCronStatAppMessages(processCronAppId)

    // MAU is now recorded on the device's first day in the billing window, so
    // an active app may legitimately have no fresh daily_mau rows anymore.
    await executeSQL(`DELETE FROM public.daily_mau WHERE app_id = $1`, [processCronAppId])
    await executeSQL(
      `UPDATE public.app_versions SET created_at = NOW() - INTERVAL '45 days' WHERE app_id = $1`,
      [processCronAppId],
    )

    await executeSQL(
      `INSERT INTO public.device_usage (device_id, app_id, timestamp, org_id) VALUES ($1, $2, NOW() - INTERVAL '10 minutes', $3)`,
      [randomUUID(), processCronAppId, ORG_ID_CRON_QUEUE],
    )
    await executeSQL(
      `INSERT INTO public.bandwidth_usage (device_id, app_id, file_size, timestamp) VALUES ($1, $2, $3, NOW() - INTERVAL '10 minutes')`,
      [randomUUID(), processCronAppId, 4096],
    )

    await executeSQL(`SELECT public.process_cron_stats_jobs()`)

    const queuedMessages = await getCronStatAppMessages(processCronAppId)
    expect(queuedMessages).toHaveLength(1)
    expect(queuedMessages[0]?.message?.payload?.appId).toBe(processCronAppId)
    expect(queuedMessages[0]?.message?.payload?.orgId).toBe(ORG_ID_CRON_QUEUE)
    expect(queuedMessages[0]?.message?.payload?.todayOnly).toBe(false)
  })

  it('an immediate refresh promotes a job parked in a staggered stats slot', async () => {
    const appId = processCronAppId
    await clearCronStatAppMessages(appId)
    await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE app_id = $1`, [appId])

    await executeSQL(`SELECT public.queue_cron_stat_app_for_app($1, $2, 600)`, [appId, ORG_ID_CRON_QUEUE])
    const [parked] = await executeSQL(
      `SELECT vt > now() + INTERVAL '5 minutes' AS parked FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $1`,
      [appId],
    )
    expect(parked?.parked).toBe(true)

    const [before] = await executeSQL(
      `SELECT stats_refresh_requested_at::text AS requested_at FROM public.app_stats_refresh_state WHERE app_id = $1`,
      [appId],
    )

    // Still inside the 5-minute request TTL the parked job just stamped.
    await executeSQL(`SELECT public.queue_cron_stat_app_for_app($1, $2)`, [appId, ORG_ID_CRON_QUEUE])

    // Chart refresh RPCs report an app as queued only when this stamp advances.
    const [after] = await executeSQL(
      `SELECT stats_refresh_requested_at > $2::timestamp AS advanced FROM public.app_stats_refresh_state WHERE app_id = $1`,
      [appId, before?.requested_at],
    )
    expect(after?.advanced).toBe(true)

    const rows = await executeSQL(
      `SELECT vt <= clock_timestamp() AS readable FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $1`,
      [appId],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.readable).toBe(true)
  })

  it('does not queue an app twice and honours the request TTL', async () => {
    const appId = processCronAppId
    await clearCronStatAppMessages(appId)
    await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE app_id = $1`, [appId])

    await executeSQL(`SELECT public.process_cron_stats_jobs()`)
    expect(await getCronStatAppMessages(appId)).toHaveLength(1)

    // Still queued: a second run must not add another message.
    await executeSQL(
      `UPDATE public.app_stats_refresh_state SET stats_refresh_requested_at = stats_refresh_requested_at - INTERVAL '1 hour' WHERE app_id = $1`,
      [appId],
    )
    await executeSQL(`SELECT public.process_cron_stats_jobs()`)
    expect(await getCronStatAppMessages(appId)).toHaveLength(1)

    // Not queued, but requested inside the 5-minute TTL: no message either.
    await clearCronStatAppMessages(appId)
    await executeSQL(
      `UPDATE public.app_stats_refresh_state SET stats_refresh_requested_at = timezone('UTC', clock_timestamp()) WHERE app_id = $1`,
      [appId],
    )
    await executeSQL(`SELECT public.process_cron_stats_jobs()`)
    expect(await getCronStatAppMessages(appId)).toHaveLength(0)

    // Fresh stats inside the TTL: still nothing; once both are old, it is queued again.
    await executeSQL(
      `UPDATE public.app_stats_refresh_state
        SET stats_refresh_requested_at = timezone('UTC', clock_timestamp()) - INTERVAL '1 hour',
            stats_updated_at = timezone('UTC', clock_timestamp())
        WHERE app_id = $1`,
      [appId],
    )
    await executeSQL(`SELECT public.process_cron_stats_jobs()`)
    expect(await getCronStatAppMessages(appId)).toHaveLength(0)

    await executeSQL(
      `UPDATE public.app_stats_refresh_state SET stats_updated_at = timezone('UTC', clock_timestamp()) - INTERVAL '1 hour' WHERE app_id = $1`,
      [appId],
    )
    await executeSQL(`SELECT public.process_cron_stats_jobs()`)
    const queued = await getCronStatAppMessages(appId)
    expect(queued).toHaveLength(1)
    expect(queued[0]?.message).toEqual({
      function_name: 'cron_stat_app',
      function_type: 'cloudflare',
      payload: { appId, orgId: ORG_ID_CRON_QUEUE, todayOnly: false },
    })
    await clearCronStatAppMessages(appId)
  })

  it('queues a build-only app (no bundle, no devices) that used native builds', async () => {
    const appId = `com.cron.buildonly.${randomUUID().slice(0, 8)}`
    await executeSQL(`INSERT INTO public.apps (app_id, icon_url, owner_org, name) VALUES ($1, '', $2, $1)`, [appId, ORG_ID_CRON_QUEUE])
    try {
      await executeSQL(`SELECT public.process_cron_stats_jobs()`)
      expect(await getCronStatAppMessages(appId)).toHaveLength(0)

      await executeSQL(
        `INSERT INTO public.daily_build_time (app_id, date, build_time_unit, build_count) VALUES ($1, (now() - INTERVAL '3 days')::date, 600, 1)`,
        [appId],
      )
      await executeSQL(`SELECT public.process_cron_stats_jobs()`)
      const queued = await getCronStatAppMessages(appId)
      expect(queued).toHaveLength(1)
      expect(queued[0]?.message?.payload).toEqual({ appId, orgId: ORG_ID_CRON_QUEUE, todayOnly: false })
    }
    finally {
      await clearCronStatAppMessages(appId)
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE app_id = $1`, [appId])
      await executeSQL(`DELETE FROM public.daily_build_time WHERE app_id = $1`, [appId])
      await executeSQL(`DELETE FROM public.apps WHERE app_id = $1`, [appId])
    }
  })

  it('refreshes an idle yearly-plan org once its monthly usage cycle rolled over since the last plan calculation', async () => {
    // Dedicated org: other SQL tests rewrite plan_calculated_at on the shared cron org.
    const orgId = randomUUID()
    const customerId = `cus_rollover_${orgId.slice(0, 8)}`
    const appId = `com.cron.rollover.${orgId.slice(0, 8)}`
    await executeSQL(
      `INSERT INTO public.stripe_info (customer_id, status, product_id, subscription_id, subscription_anchor_start, subscription_anchor_end, is_good_plan)
        VALUES ($1, 'succeeded', 'prod_LQIregjtNduh4q', $2, now() - INTERVAL '100 days', now() + INTERVAL '265 days', true)`,
      [customerId, `sub_rollover_${orgId.slice(0, 8)}`],
    )
    await executeSQL(
      `INSERT INTO public.orgs (id, name, management_email, created_by, customer_id) VALUES ($1::uuid, $2, $3, $4::uuid, $5)`,
      [orgId, `Rollover Org ${orgId}`, TEST_EMAIL, USER_ID, customerId],
    )
    await executeSQL(`INSERT INTO public.apps (app_id, icon_url, owner_org, name) VALUES ($1, '', $2, $1)`, [appId, orgId])
    try {
      // Inside the yearly Stripe period but before the current monthly usage cycle.
      await executeSQL(
        `INSERT INTO public.org_stats_refresh_state (org_id, plan_calculated_at) VALUES ($1, now() - INTERVAL '40 days')
          ON CONFLICT (org_id) DO UPDATE SET plan_calculated_at = EXCLUDED.plan_calculated_at`,
        [orgId],
      )
      await executeSQL(`SELECT public.process_cron_stats_jobs()`)
      expect(await getCronStatAppMessages(appId)).toHaveLength(1)

      // Plan already calculated in the current cycle: an idle app stays quiet.
      await clearCronStatAppMessages(appId)
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE app_id = $1`, [appId])
      await executeSQL(`UPDATE public.org_stats_refresh_state SET plan_calculated_at = now() WHERE org_id = $1`, [orgId])
      await executeSQL(`SELECT public.process_cron_stats_jobs()`)
      expect(await getCronStatAppMessages(appId)).toHaveLength(0)
    }
    finally {
      await clearCronStatAppMessages(appId)
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE app_id = $1`, [appId])
      await executeSQL(`DELETE FROM public.apps WHERE app_id = $1`, [appId])
      await executeSQL(`DELETE FROM public.org_stats_refresh_state WHERE org_id = $1`, [orgId])
      await executeSQL(`DELETE FROM public.orgs WHERE id = $1::uuid`, [orgId])
      await executeSQL(`DELETE FROM public.stripe_info WHERE customer_id = $1`, [customerId])
    }
  })

  it('drains cron_stat_app within the Analytics Engine API budget', async () => {
    // 4 SQL API calls per app; up to 10 consumer calls per minute; the token
    // allows 1,200 requests per 5 minutes and is shared with dashboards.
    const [task] = await executeSQL<{ batch_size: number, minute_interval: number }>(
      `SELECT batch_size, minute_interval FROM public.cron_tasks WHERE name = 'stat_app_queue'`,
    )
    expect(task).toEqual({ batch_size: 3, minute_interval: 1 })
    const callsPerFiveMinutes = 4 * task!.batch_size * 10 * 5
    expect(callsPerFiveMinutes).toBeLessThanOrEqual(600)
  })

  it('indexes the queued-job lookups by payload id', async () => {
    const indexes = await executeSQL<{ indexname: string, indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'pgmq' AND tablename IN ('q_cron_stat_app', 'q_cron_stat_org')
        ORDER BY indexname`,
    )
    const definitions = indexes.map(index => index.indexdef)
    expect(definitions.some(def => def.includes('q_cron_stat_app') && def.includes(`'appId'`))).toBe(true)
    expect(definitions.some(def => def.includes('q_cron_stat_org') && def.includes(`'orgId'`))).toBe(true)

    // The lookups in queue_cron_stat_app_for_app, process_cron_stats_jobs and
    // process_cron_stat_org_jobs match the indexed expressions. Tiny test
    // tables may still prefer a sequential scan, so disable it for the check.
    const client = await (await getPostgresClient()).connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL enable_seqscan = off')
      const appPlan = await client.query(
        `EXPLAIN SELECT 1 FROM pgmq.q_cron_stat_app queued_job
          WHERE queued_job.message->'payload'->>'appId' = $1::character varying`,
        ['com.example.index'],
      )
      const orgPlan = await client.query(
        `EXPLAIN SELECT 1 FROM pgmq.q_cron_stat_org queued_job
          WHERE queued_job.message->'payload'->>'orgId' = $1::uuid::text`,
        [ORG_ID_CRON_QUEUE],
      )
      expect(appPlan.rows.map(row => row['QUERY PLAN']).join('\n')).toContain('q_cron_stat_app_payload_app_id_idx')
      expect(orgPlan.rows.map(row => row['QUERY PLAN']).join('\n')).toContain('q_cron_stat_org_payload_org_id_idx')
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
    }
  })

  it('releases the stats burst 20 apps per minute aligned to minute boundaries', async () => {
    const prefix = `com.cron.stagger.${randomUUID().slice(0, 8)}`
    // 41 apps spans 3 slots (20, 20, 1).
    const appIds = Array.from({ length: 41 }, (_, index) => `${prefix}.${index}`)
    await executeSQL(
      `INSERT INTO public.apps (app_id, icon_url, owner_org, name)
        SELECT id, '', $2, id FROM unnest($1::varchar[]) AS id`,
      [appIds, ORG_ID_CRON_QUEUE],
    )
    await executeSQL(
      `INSERT INTO public.app_versions (app_id, name, owner_org)
        SELECT id, '1.0.0', $2 FROM unnest($1::varchar[]) AS id`,
      [appIds, ORG_ID_CRON_QUEUE],
    )

    try {
      // pgmq stamps enqueued_at with now(), so this run's messages share the
      // statement timestamp returned here.
      const [run] = await executeSQL(
        `SELECT now()::text AS started_at FROM (SELECT public.process_cron_stats_jobs()) AS job`,
      )
      const rows = await executeSQL<{
        delay_seconds: number
        vt_second: number
        vt_epoch: number
      }>(
        `SELECT
            EXTRACT(EPOCH FROM (vt - enqueued_at))::float AS delay_seconds,
            EXTRACT(SECOND FROM vt)::float AS vt_second,
            EXTRACT(EPOCH FROM vt)::float AS vt_epoch
          FROM pgmq.q_cron_stat_app
          WHERE enqueued_at = $1::timestamptz
          ORDER BY msg_id`,
        [run?.started_at],
      )

      expect(rows.length).toBeGreaterThanOrEqual(appIds.length)

      const slot0 = rows.slice(0, 20)
      const slot1 = rows.slice(20, 40)
      const slot2 = rows.slice(40, Math.min(rows.length, 60))

      for (const row of slot0) {
        expect(row.delay_seconds).toBeGreaterThanOrEqual(-1)
        expect(row.delay_seconds).toBeLessThanOrEqual(5)
      }

      const slot1Epochs = slot1.map(row => row.vt_epoch)
      expect(Math.max(...slot1Epochs) - Math.min(...slot1Epochs)).toBeLessThanOrEqual(1)
      for (const row of slot1) {
        expect(row.delay_seconds).toBeGreaterThanOrEqual(9)
        // enqueued_at uses transaction-start now() while v_base_minute uses later
        // clock_timestamp(), which can cross :50 while active_apps executes.
        expect(row.delay_seconds).toBeLessThanOrEqual(75)
        expect(row.vt_second >= 58 || row.vt_second <= 2).toBe(true)
      }

      expect(slot2.length).toBeGreaterThanOrEqual(1)
      const slot1Epoch = slot1[0]!.vt_epoch
      for (const row of slot2) {
        expect(Math.abs((row.vt_epoch - slot1Epoch) - 60)).toBeLessThanOrEqual(2)
      }
    }
    finally {
      await executeSQL(`DELETE FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::varchar[])`, [appIds])
      await executeSQL(`DELETE FROM public.app_versions WHERE app_id = ANY($1::varchar[])`, [appIds])
      await executeSQL(`DELETE FROM public.apps WHERE app_id = ANY($1::varchar[])`, [appIds])
    }
  })

  it('reads earlier-vt immediate refreshes before lower-msg_id staggered burst messages', async () => {
    const suffix = randomUUID().slice(0, 8)
    const staggeredAppId = `com.cron.order.stagger.${suffix}`
    const immediateAppId = `com.cron.order.immediate.${suffix}`
    await executeSQL(
      `INSERT INTO public.apps (app_id, icon_url, owner_org, name) VALUES
        ($1, '', $3, $1),
        ($2, '', $3, $2)`,
      [staggeredAppId, immediateAppId, ORG_ID_CRON_QUEUE],
    )

    try {
      await executeSQL(`SELECT public.queue_cron_stat_app_for_app($1, $2, 120)`, [staggeredAppId, ORG_ID_CRON_QUEUE])
      await executeSQL(`SELECT public.queue_cron_stat_app_for_app($1, $2, 0)`, [immediateAppId, ORG_ID_CRON_QUEUE])

      const [orderCheck] = await executeSQL<{ staggered_id: string, immediate_id: string }>(
        `SELECT
            (SELECT msg_id::text FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $1) AS staggered_id,
            (SELECT msg_id::text FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = $2) AS immediate_id`,
        [staggeredAppId, immediateAppId],
      )
      expect(Number(orderCheck?.staggered_id)).toBeLessThan(Number(orderCheck?.immediate_id))

      // Place both before any unrelated row in q_cron_stat_app while keeping immediateAppId's vt strictly earlier.
      await executeSQL(
        `WITH base AS (
          SELECT LEAST(clock_timestamp(), COALESCE(MIN(vt), clock_timestamp())) AS earliest_vt
          FROM pgmq.q_cron_stat_app
        )
        UPDATE pgmq.q_cron_stat_app q
        SET vt = CASE
          WHEN q.message->'payload'->>'appId' = $2 THEN base.earliest_vt - INTERVAL '20 seconds'
          ELSE base.earliest_vt - INTERVAL '10 seconds'
        END
        FROM base
        WHERE q.message->'payload'->>'appId' = ANY($1::varchar[])`,
        [[staggeredAppId, immediateAppId], immediateAppId],
      )

      const firstRead = await executeSQL<{ message: { payload?: { appId?: string } } }>(
        `SELECT message FROM pgmq.read('cron_stat_app', 120, 1)`,
      )
      expect(firstRead).toHaveLength(1)
      expect(firstRead[0]?.message?.payload?.appId).toBe(immediateAppId)

      const secondRead = await executeSQL<{ message: { payload?: { appId?: string } } }>(
        `SELECT message FROM pgmq.read('cron_stat_app', 120, 1)`,
      )
      expect(secondRead).toHaveLength(1)
      expect(secondRead[0]?.message?.payload?.appId).toBe(staggeredAppId)
    }
    finally {
      await executeSQL(`DELETE FROM pgmq.q_cron_stat_app WHERE message->'payload'->>'appId' = ANY($1::varchar[])`, [[staggeredAppId, immediateAppId]])
      await executeSQL(`DELETE FROM public.app_stats_refresh_state WHERE app_id = ANY($1::varchar[])`, [[staggeredAppId, immediateAppId]])
      await executeSQL(`DELETE FROM public.apps WHERE app_id = ANY($1::varchar[])`, [[staggeredAppId, immediateAppId]])
    }
  })
})

