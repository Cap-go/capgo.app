import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'

const migrationSql = await readFile(
  new URL('../supabase/migrations/20261215180000_fix_cron_scheduler_and_stat_app_queue.sql', import.meta.url),
  'utf8',
)

function extractProcessAllCronTasksSql(sql: string): string {
  const match = sql.match(/CREATE OR REPLACE FUNCTION public\.process_all_cron_tasks\(\)[\s\S]*?\n\$\$;/m)
  if (!match)
    throw new Error('Could not find process_all_cron_tasks() in migration SQL')
  return match[0]
}

describe('cron scheduler watermark and pgmq.read vt ordering', () => {
  it('installs cron_scheduler_state with RLS deny-all and restricted privileges', async () => {
    const { database } = await createMigratedPgliteDatabase()
    try {
      const { rows } = await database.query<{
        rls_enabled: boolean
        has_deny_policy: boolean
        anon_privs: boolean
        auth_privs: boolean
        service_select: boolean
        service_insert: boolean
        service_update: boolean
        row_count: number
        seeded_unprocessed: boolean
      }>(`
        SELECT
          c.relrowsecurity AS rls_enabled,
          EXISTS (
            SELECT 1 FROM pg_policy p
            WHERE p.polrelid = c.oid
              AND NOT p.polpermissive
              AND p.polcmd = '*'
              AND pg_get_expr(p.polqual, p.polrelid) = 'false'
              AND pg_get_expr(p.polwithcheck, p.polrelid) = 'false'
          ) AS has_deny_policy,
          has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS anon_privs,
          has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS auth_privs,
          has_table_privilege('service_role', c.oid, 'SELECT') AS service_select,
          has_table_privilege('service_role', c.oid, 'INSERT') AS service_insert,
          has_table_privilege('service_role', c.oid, 'UPDATE') AS service_update,
          (SELECT count(*)::int FROM public.cron_scheduler_state) AS row_count,
          (SELECT last_minute_run = '-infinity'::timestamptz FROM public.cron_scheduler_state WHERE id = true) AS seeded_unprocessed
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'cron_scheduler_state'
      `)
      expect(rows).toEqual([
        {
          rls_enabled: true,
          has_deny_policy: true,
          anon_privs: false,
          auth_privs: false,
          service_select: true,
          service_insert: true,
          service_update: true,
          row_count: 1,
          seeded_unprocessed: true,
        },
      ])
    }
    finally {
      await database.close()
    }
  }, 60_000)

  it('runs minute, hourly, daily/dow/dom, and rollout ticks reliably without second < 10 drops', async () => {
    const { database } = await createMigratedPgliteDatabase()
    try {
      const procSql = extractProcessAllCronTasksSql(migrationSql)
      const lockIndex = procSql.indexOf('FOR UPDATE;')
      const clockReadIndex = procSql.indexOf("pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp())")
      expect(lockIndex).toBeGreaterThan(-1)
      expect(clockReadIndex).toBeGreaterThan(lockIndex)
      const tempProcSql = procSql
        .replaceAll('public.process_all_cron_tasks()', 'pg_temp.process_all_cron_tasks()')
        .replaceAll('public.cron_scheduler_state', 'pg_temp.cron_scheduler_state')
        .replaceAll('public.cron_tasks', 'pg_temp.cron_tasks')
        .replaceAll('public.enqueue_cron_tick', 'pg_temp.enqueue_cron_tick')
        .replaceAll('public.process_function_queue', 'pg_temp.process_function_queue')
        .replaceAll(
          `pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp())`,
          `pg_catalog.date_trunc('minute', pg_temp.test_now())`,
        )
        .replaceAll('pg_catalog.pg_try_advisory_lock(1)', 'pg_catalog.pg_try_advisory_lock(76318431)')
        .replaceAll('pg_catalog.pg_advisory_unlock(1)', 'pg_catalog.pg_advisory_unlock(76318431)')

      await database.exec(`
        CREATE TEMP TABLE cron_scheduler_state (
          id boolean PRIMARY KEY DEFAULT true CHECK (id),
          last_minute_run timestamptz NOT NULL DEFAULT '-infinity'::timestamptz
        );
        CREATE TEMP TABLE cron_tasks (
          id int, name text, enabled boolean DEFAULT true, task_type text,
          target text, payload jsonb, batch_size int, second_interval int,
          minute_interval int, hour_interval int, run_at_hour int,
          run_at_minute int, run_on_dow int, run_on_day int
        );
        CREATE TEMP TABLE cron_clock (ts timestamptz NOT NULL);
        INSERT INTO cron_clock VALUES ('2026-12-15 13:27:00+00');
        CREATE TEMP TABLE cron_observed (run_tag text, name text);
        CREATE TEMP TABLE cron_tag (tag text NOT NULL);
        INSERT INTO cron_tag VALUES ('init');

        CREATE FUNCTION pg_temp.test_now() RETURNS timestamptz
        LANGUAGE sql STABLE SET search_path = '' AS $$ SELECT ts FROM pg_temp.cron_clock LIMIT 1 $$;

        CREATE FUNCTION pg_temp.enqueue_cron_tick(queue_name text, payload jsonb)
        RETURNS void LANGUAGE sql SET search_path = '' AS $$
          INSERT INTO pg_temp.cron_observed VALUES ((SELECT tag FROM pg_temp.cron_tag LIMIT 1), 'queue:' || queue_name);
        $$;

        CREATE FUNCTION pg_temp.process_function_queue(queue_names text[], batch_size int DEFAULT 950)
        RETURNS void LANGUAGE sql SET search_path = '' AS $$
          INSERT INTO pg_temp.cron_observed
          SELECT (SELECT tag FROM pg_temp.cron_tag LIMIT 1), 'fq:' || u.name
          FROM pg_catalog.unnest(queue_names) AS u(name);
        $$;

        CREATE FUNCTION pg_temp.record_fn(fn_name text)
        RETURNS void LANGUAGE sql SET search_path = '' AS $$
          INSERT INTO pg_temp.cron_observed VALUES ((SELECT tag FROM pg_temp.cron_tag LIMIT 1), fn_name);
        $$;

        CREATE FUNCTION pg_temp.fail_fn()
        RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          RAISE EXCEPTION 'boom';
        END;
        $$;

        INSERT INTO pg_temp.cron_tasks (id, name, task_type, target, second_interval, minute_interval, hour_interval, run_at_hour, run_at_minute, run_on_dow, run_on_day) VALUES
          (1, 'sec_task', 'function', 'pg_temp.record_fn(''sec_task'')', 10, NULL, NULL, NULL, NULL, NULL, NULL),
          (2, 'min_task', 'function', 'pg_temp.record_fn(''min_task'')', NULL, 1, NULL, NULL, NULL, NULL, NULL),
          (3, 'five_min_task', 'function', 'pg_temp.record_fn(''five_min_task'')', NULL, 5, NULL, NULL, NULL, NULL, NULL),
          (4, 'stats_jobs', 'function', 'pg_temp.record_fn(''stats_jobs'')', NULL, NULL, 6, NULL, 0, NULL, NULL),
          (5, 'zone_bw', 'function', 'pg_temp.record_fn(''zone_bw'')', NULL, NULL, 1, NULL, 7, NULL, NULL),
          (6, 'weekly_tue', 'function', 'pg_temp.record_fn(''weekly_tue'')', NULL, NULL, NULL, 14, 15, 2, NULL),
          (7, 'monthly_15', 'function', 'pg_temp.record_fn(''monthly_15'')', NULL, NULL, NULL, 14, 15, NULL, 15),
          (8, 'failing_task', 'function', 'pg_temp.fail_fn()', NULL, 1, NULL, NULL, NULL, NULL, NULL),
          (9, 'stat_app_queue', 'function_queue', '["cron_stat_app"]', NULL, 1, NULL, NULL, NULL, NULL, NULL);
      `)
      expect(tempProcSql).toContain("pg_catalog.date_trunc('minute', pg_temp.test_now())")
      await database.exec(tempProcSql)

      const runTick = async (tag: string, isoTime: string) => {
        await database.query(`UPDATE pg_temp.cron_clock SET ts = $1::timestamptz`, [isoTime])
        await database.query(`UPDATE pg_temp.cron_tag SET tag = $1`, [tag])
        await database.exec(`SELECT pg_temp.process_all_cron_tasks()`)
        const { rows } = await database.query<{ name: string }>(
          `SELECT name FROM pg_temp.cron_observed WHERE run_tag = $1 ORDER BY name`,
          [tag],
        )
        return rows.map(r => r.name)
      }

      // First run starts from '-infinity': only runs current_minute_ts (no backlog).
      // failing_task (id=8) raises and is caught; stat_app_queue (id=9) still runs after it.
      const t0 = await runTick('t0', '2026-12-15T13:27:09.560Z')
      expect(t0).toEqual(['fq:cron_rollout_auto_pause', 'fq:cron_stat_app', 'min_task', 'sec_task'])

      // 13:28:09.56Z (formerly rounded 9.56 -> 10 and skipped!): still runs.
      const t1 = await runTick('t1', '2026-12-15T13:28:09.560Z')
      expect(t1).toContain('min_task')
      expect(t1).toContain('fq:cron_stat_app')

      // 13:29:09.99Z runs minute tasks once.
      const t2 = await runTick('t2', '2026-12-15T13:29:09.990Z')
      expect(t2).toContain('min_task')
      expect(t2).toContain('fq:cron_stat_app')

      // Second tick in the same minute (13:29:19.99Z) must NOT re-run minute tasks.
      const t3 = await runTick('t3', '2026-12-15T13:29:19.990Z')
      expect(t3).toEqual(['fq:cron_rollout_auto_pause', 'sec_task'])

      // Wrap minute starting at :10.002Z (like 13:33 in prod) still runs!
      // Jumping from 13:29 to 13:33 catches up 13:30 (minute % 5 = 0) too.
      const t4 = await runTick('t4', '2026-12-15T13:33:10.002Z')
      expect(t4).toEqual([
        'five_min_task',
        'fq:cron_rollout_auto_pause',
        'fq:cron_stat_app',
        'min_task',
        'queue:cron_rollout_auto_pause',
        'sec_task',
      ])

      // Single-minute step into a wrap minute starting at :10.002Z (13:33 -> 13:34:10.002Z).
      const t4b = await runTick('t4b', '2026-12-15T13:34:10.002Z')
      expect(t4b).toEqual(['fq:cron_rollout_auto_pause', 'fq:cron_stat_app', 'min_task', 'sec_task'])

      // Catch-up across 05:59 -> 06:01 (skipping 06:00): runs 06:00 tasks once without double-running 1-min tasks.
      await database.query(`UPDATE pg_temp.cron_scheduler_state SET last_minute_run = '2026-12-15T05:59:00Z'::timestamptz`)
      const tCatchup = await runTick('t_catchup', '2026-12-15T06:01:05Z')
      expect(tCatchup).toEqual([
        'five_min_task',
        'fq:cron_rollout_auto_pause',
        'fq:cron_stat_app',
        'min_task',
        'queue:cron_rollout_auto_pause',
        'sec_task',
        'stats_jobs',
      ])

      // Late tick at 07:07:35Z triggers hour_interval=1, run_at_minute=7.
      await database.query(`UPDATE pg_temp.cron_scheduler_state SET last_minute_run = '2026-12-15T07:06:00Z'::timestamptz`)
      const tLateHourly = await runTick('t_late_hourly', '2026-12-15T07:07:35Z')
      expect(tLateHourly).toContain('zone_bw')

      // Gap > 15 minutes does NOT replay skipped historical minutes (only evaluates current_minute_ts).
      await database.query(`UPDATE pg_temp.cron_scheduler_state SET last_minute_run = '2026-12-15T05:30:00Z'::timestamptz`)
      const tLargeGap = await runTick('t_large_gap', '2026-12-15T06:01:10Z')
      expect(tLargeGap).not.toContain('stats_jobs')
      expect(tLargeGap).not.toContain('five_min_task')
      expect(tLargeGap).toContain('min_task')

      // run_at_hour + run_on_dow + run_on_day on Tuesday 2026-12-15 14:15 UTC (DOW=2, DAY=15).
      await database.query(`UPDATE pg_temp.cron_scheduler_state SET last_minute_run = '2026-12-15T14:14:00Z'::timestamptz`)
      const tDaily = await runTick('t_daily', '2026-12-15T14:15:25Z')
      expect(tDaily).toContain('weekly_tue')
      expect(tDaily).toContain('monthly_15')

      // Watermark ahead of current_minute_ts recovers instead of stalling minute tasks.
      await database.query(`UPDATE pg_temp.cron_scheduler_state SET last_minute_run = '2026-12-15T16:00:00Z'::timestamptz`)
      const tFutureWatermark = await runTick('t_future_watermark', '2026-12-15T14:16:10Z')
      expect(tFutureWatermark).toContain('min_task')
      expect(tFutureWatermark).toContain('fq:cron_stat_app')
      const wmRows = await database.query<{ epoch: string | number }>(
        `SELECT EXTRACT(EPOCH FROM last_minute_run)::bigint AS epoch FROM pg_temp.cron_scheduler_state WHERE id = true`,
      )
      expect(Number(wmRows.rows[0]?.epoch)).toBe(Math.floor(Date.parse('2026-12-15T14:16:00Z') / 1000))

      // Advisory lock was released cleanly.
      const lockCheck = await database.query<{ unlocked: boolean }>(`SELECT pg_catalog.pg_advisory_unlock(76318431) AS unlocked`)
      expect(lockCheck.rows[0]?.unlocked).toBe(false)
    }
    finally {
      await database.close()
    }
  }, 60_000)

  it('orders pgmq.read by (vt ASC, msg_id ASC)', async () => {
    const { database } = await createMigratedPgliteDatabase()
    try {
      await database.exec(`SELECT pgmq.create('test_vt_order')`)

      // Send 3 immediate messages: equal/nearly-equal vt must preserve msg_id send order.
      await database.exec(`
        SELECT pgmq.send('test_vt_order', '{"id":"eq-1"}'::jsonb, 0);
        SELECT pgmq.send('test_vt_order', '{"id":"eq-2"}'::jsonb, 0);
        SELECT pgmq.send('test_vt_order', '{"id":"eq-3"}'::jsonb, 0);
      `)
      await database.exec(`UPDATE pgmq.q_test_vt_order SET vt = '2026-12-15T12:00:00Z'::timestamptz`)

      const eqRows = await database.query<{ msg_id: number, message: { id: string } }>(
        `SELECT msg_id, message FROM pgmq.read('test_vt_order', 60, 3)`,
      )
      expect(eqRows.rows.map(r => r.message.id)).toEqual(['eq-1', 'eq-2', 'eq-3'])

      // Clear and test out-of-order vt vs msg_id:
      // msg 4 inserted earlier with later vt (12:05Z), msg 5 inserted later with earlier vt (12:01Z).
      await database.exec(`DELETE FROM pgmq.q_test_vt_order`)
      await database.exec(`
        SELECT pgmq.send('test_vt_order', '{"id":"staggered"}'::jsonb, 0);
        SELECT pgmq.send('test_vt_order', '{"id":"immediate"}'::jsonb, 0);
      `)
      await database.exec(`
        UPDATE pgmq.q_test_vt_order
        SET vt = CASE
          WHEN message->>'id' = 'staggered' THEN '2026-12-15T12:05:00Z'::timestamptz
          ELSE '2026-12-15T12:01:00Z'::timestamptz
        END
      `)

      const first = await database.query<{ msg_id: number, message: { id: string } }>(
        `SELECT msg_id, message FROM pgmq.read('test_vt_order', 60, 1)`,
      )
      expect(first.rows.map(r => r.message.id)).toEqual(['immediate'])

      const second = await database.query<{ msg_id: number, message: { id: string } }>(
        `SELECT msg_id, message FROM pgmq.read('test_vt_order', 60, 1)`,
      )
      expect(second.rows.map(r => r.message.id)).toEqual(['staggered'])
    }
    finally {
      await database.close()
    }
  }, 60_000)
})
