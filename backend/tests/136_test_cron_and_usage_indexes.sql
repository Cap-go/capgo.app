-- Verify guarded covering indexes on public.daily_build_time, public.daily_mau,
-- public.daily_version, and public.device_usage exist, are valid, are chosen by
-- the planner for process_daily_fail_ratio_email() and process_cron_stats_jobs()
-- query patterns, and return identical results to sequential scans.
BEGIN;

SELECT plan(17);

-- 1. All four indexes exist, are valid, and match exact expected definitions.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_daily_version_date_app_id_cover'
      AND i.indrelid = 'public.daily_version'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(date, app_id) INCLUDE (install, fail)%'
  ),
  'daily_version has valid covering index idx_daily_version_date_app_id_cover (date, app_id) INCLUDE (install, fail)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_daily_mau_date_positive_cover'
      AND i.indrelid = 'public.daily_mau'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(date) INCLUDE (app_id) WHERE (mau > 0)%'
  ),
  'daily_mau has valid partial covering index idx_daily_mau_date_positive_cover (date) INCLUDE (app_id) WHERE (mau > 0)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_device_usage_timestamp_app_id_cover'
      AND i.indrelid = 'public.device_usage'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%("timestamp") INCLUDE (app_id)%'
  ),
  'device_usage has valid covering index idx_device_usage_timestamp_app_id_cover ("timestamp") INCLUDE (app_id)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_daily_build_time_date_app_id_cover'
      AND i.indrelid = 'public.daily_build_time'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(date) INCLUDE (app_id)%'
  ),
  'daily_build_time has valid covering index idx_daily_build_time_date_app_id_cover (date) INCLUDE (app_id)'
);

-- 2. Seed realistic multi-app, multi-year history so the cost-based planner
--    deterministically chooses the new indexes without disabling Seq Scan.
SET LOCAL TimeZone = 'UTC';

INSERT INTO public.daily_version (date, app_id, version_name, get, fail, install, uninstall)
SELECT
  CURRENT_DATE - d,
  'com.pgtap136.hist.app' || lpad(a::text, 3, '0'),
  '1.0.' || v,
  100 + ((a + d + v) % 50),
  (a + d) % 3,
  20 + ((a + d) % 25),
  (a + d) % 2
FROM generate_series(2, 241) AS d
CROSS JOIN generate_series(1, 50) AS a
CROSS JOIN generate_series(1, 2) AS v;

-- Add a small slice for yesterday (only 5 apps out of 50) so yesterday selectivity is realistic.
INSERT INTO public.daily_version (date, app_id, version_name, get, fail, install, uninstall)
SELECT
  CURRENT_DATE - 1,
  'com.pgtap136.hist.app' || lpad(a::text, 3, '0'),
  '1.0.' || v,
  120,
  2,
  30,
  0
FROM generate_series(1, 5) AS a
CROSS JOIN generate_series(1, 2) AS v;

INSERT INTO public.daily_mau (app_id, date, mau)
SELECT
  'com.pgtap136.hist.app' || lpad(a::text, 3, '0'),
  CURRENT_DATE - d,
  CASE
    WHEN d <= 29 AND a <= 5 THEN 25 + a
    WHEN d > 35 AND a % 2 = 0 THEN 100
    ELSE 0
  END
FROM generate_series(1, 240) AS d
CROSS JOIN generate_series(1, 80) AS a;

-- Clear demo seed rows inside this rolled-back transaction so device_usage reflects
-- multi-year history rather than backend/seed.sql's 60-day demo fleet (~73k rows
-- across 5 apps, ~50% within 30 days, which makes Postgres 18 skip-scan the smaller
-- app_id-leading index on a 30-day window). DELETE is MVCC-safe (no TRUNCATE).
DELETE FROM public.device_usage;

INSERT INTO public.device_usage (device_id, app_id, "timestamp", org_id, version_build, platform)
SELECT
  'pgtap136-dev-' || (g % 2000),
  'com.pgtap136.hist.app' || lpad(((g % 80) + 1)::text, 3, '0'),
  CASE
    WHEN g <= 25 THEN (now() AT TIME ZONE 'UTC') - ((g::numeric / 25.0) * INTERVAL '4 minutes')
    WHEN g <= 400 THEN (now() AT TIME ZONE 'UTC') - INTERVAL '2 days' - ((g::numeric / 400.0) * INTERVAL '18 days')
    ELSE (now() AT TIME ZONE 'UTC') - INTERVAL '40 days' - (((g - 400)::numeric / 19600.0) * INTERVAL '320 days')
  END,
  'pgtap136-org-' || ((g % 10) + 1),
  '1.0.0',
  CASE WHEN g % 2 = 0 THEN 'ios' ELSE 'android' END
FROM generate_series(1, 20000) AS g;

INSERT INTO public.daily_build_time (app_id, date, build_time_unit, build_count)
SELECT
  'com.pgtap136.hist.app' || lpad(a::text, 3, '0'),
  CURRENT_DATE - d,
  10 + (a % 20),
  1 + (a % 4)
FROM generate_series(35, 274) AS d
CROSS JOIN generate_series(1, 80) AS a;

INSERT INTO public.daily_build_time (app_id, date, build_time_unit, build_count)
SELECT
  'com.pgtap136.hist.app' || lpad(a::text, 3, '0'),
  CURRENT_DATE - d,
  15,
  2
FROM generate_series(1, 15) AS d
CROSS JOIN generate_series(1, 5) AS a;

ANALYZE public.daily_version;
ANALYZE public.daily_mau;
ANALYZE public.device_usage;
ANALYZE public.daily_build_time;

CREATE FUNCTION pg_temp.plan_text(p_sql text)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_line text;
  v_out text := '';
BEGIN
  FOR v_line IN EXECUTE 'EXPLAIN (COSTS OFF) ' || p_sql LOOP
    v_out := v_out || v_line || E'\n';
  END LOOP;
  RETURN v_out;
END;
$$;

-- 3. Confirm EXPLAIN picks each new covering index naturally.
SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      dv.app_id,
      SUM(COALESCE(dv.install, 0)) AS total_installs,
      SUM(COALESCE(dv.fail, 0)) AS total_fails
    FROM public.daily_version dv
    WHERE dv.date = CURRENT_DATE - INTERVAL '1 day'
    GROUP BY dv.app_id
    HAVING SUM(COALESCE(dv.install, 0)) >= 10
  $q$) LIKE '%idx_daily_version_date_app_id_cover%',
  'process_daily_fail_ratio_email query selects idx_daily_version_date_app_id_cover'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT DISTINCT dm.app_id
    FROM public.daily_mau dm
    WHERE dm.date >= pg_catalog.now() - INTERVAL '30 days'
      AND dm.mau > 0
  $q$) LIKE '%idx_daily_mau_date_positive_cover%',
  'process_cron_stats_jobs daily_mau query selects idx_daily_mau_date_positive_cover'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT DISTINCT du.app_id
    FROM public.device_usage du
    WHERE du."timestamp" >= pg_catalog.now() - INTERVAL '5 minutes'
  $q$) LIKE '%idx_device_usage_timestamp_app_id_cover%',
  'selective device_usage timestamp window naturally selects idx_device_usage_timestamp_app_id_cover'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT DISTINCT du.app_id
    FROM public.device_usage du
    WHERE du."timestamp" >= pg_catalog.now() - INTERVAL '30 days'
  $q$) LIKE '%idx_device_usage_timestamp_app_id_cover%',
  'process_cron_stats_jobs 30-day device_usage query naturally selects idx_device_usage_timestamp_app_id_cover over app_id-leading indexes'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT DISTINCT bt.app_id
    FROM public.daily_build_time bt
    WHERE bt.date >= (pg_catalog.now() - INTERVAL '30 days')::date
  $q$) LIKE '%idx_daily_build_time_date_app_id_cover%',
  'process_cron_stats_jobs daily_build_time query selects idx_daily_build_time_date_app_id_cover'
);

-- Non-regression: per-app lookups continue using app_id-leading indexes.
SELECT ok(
  pg_temp.plan_text($q$
    SELECT
      COALESCE(SUM(install), 0) AS all_updates,
      COALESCE(SUM(fail), 0) AS failed_updates,
      COALESCE(SUM(get), 0) AS update_checks
    FROM public.daily_version
    WHERE app_id = 'com.pgtap136.hist.app001'
      AND date >= (CURRENT_DATE - 30)
      AND date < CURRENT_DATE
  $q$) LIKE '%daily_version_pkey%',
  'per-app daily_version lookup keeps using daily_version_pkey'
);

SELECT ok(
  pg_temp.plan_text($q$
    SELECT count(*)
    FROM public.device_usage
    WHERE app_id = 'com.pgtap136.hist.app001'
      AND "timestamp" >= pg_catalog.now() - INTERVAL '30 days'
  $q$) LIKE '%idx_device_usage_app_timestamp_%',
  'per-app device_usage lookup keeps using an app_id-leading index'
);

-- 4. Functional equivalence: index scan vs sequential scan produces identical results
--    for all four query patterns.
CREATE TEMP TABLE expected_results (
  query_name text NOT NULL,
  result_rows text[] NOT NULL
) ON COMMIT DROP;

CREATE TEMP TABLE actual_results (
  query_name text NOT NULL,
  result_rows text[] NOT NULL
) ON COMMIT DROP;

-- Capture indexed results
INSERT INTO actual_results (query_name, result_rows)
SELECT 'daily_version', COALESCE(array_agg(r.app_id || ':' || r.total_installs || ':' || r.total_fails ORDER BY r.app_id), '{}'::text[])
FROM (
  SELECT
    dv.app_id,
    SUM(COALESCE(dv.install, 0)) AS total_installs,
    SUM(COALESCE(dv.fail, 0)) AS total_fails
  FROM public.daily_version dv
  WHERE dv.date = CURRENT_DATE - INTERVAL '1 day'
  GROUP BY dv.app_id
  HAVING SUM(COALESCE(dv.install, 0)) >= 10
) AS r;

INSERT INTO actual_results (query_name, result_rows)
SELECT 'daily_mau', COALESCE(array_agg(DISTINCT dm.app_id::text ORDER BY dm.app_id::text), '{}'::text[])
FROM public.daily_mau dm
WHERE dm.date >= pg_catalog.now() - INTERVAL '30 days'
  AND dm.mau > 0;

INSERT INTO actual_results (query_name, result_rows)
SELECT 'device_usage', COALESCE(array_agg(DISTINCT du.app_id::text ORDER BY du.app_id::text), '{}'::text[])
FROM public.device_usage du
WHERE du."timestamp" >= pg_catalog.now() - INTERVAL '30 days';

INSERT INTO actual_results (query_name, result_rows)
SELECT 'daily_build_time', COALESCE(array_agg(DISTINCT bt.app_id::text ORDER BY bt.app_id::text), '{}'::text[])
FROM public.daily_build_time bt
WHERE bt.date >= (pg_catalog.now() - INTERVAL '30 days')::date;

-- Capture sequential-scan baseline results
SET LOCAL enable_indexscan = off;
SET LOCAL enable_indexonlyscan = off;
SET LOCAL enable_bitmapscan = off;

INSERT INTO expected_results (query_name, result_rows)
SELECT 'daily_version', COALESCE(array_agg(r.app_id || ':' || r.total_installs || ':' || r.total_fails ORDER BY r.app_id), '{}'::text[])
FROM (
  SELECT
    dv.app_id,
    SUM(COALESCE(dv.install, 0)) AS total_installs,
    SUM(COALESCE(dv.fail, 0)) AS total_fails
  FROM public.daily_version dv
  WHERE dv.date = CURRENT_DATE - INTERVAL '1 day'
  GROUP BY dv.app_id
  HAVING SUM(COALESCE(dv.install, 0)) >= 10
) AS r;

INSERT INTO expected_results (query_name, result_rows)
SELECT 'daily_mau', COALESCE(array_agg(DISTINCT dm.app_id::text ORDER BY dm.app_id::text), '{}'::text[])
FROM public.daily_mau dm
WHERE dm.date >= pg_catalog.now() - INTERVAL '30 days'
  AND dm.mau > 0;

INSERT INTO expected_results (query_name, result_rows)
SELECT 'device_usage', COALESCE(array_agg(DISTINCT du.app_id::text ORDER BY du.app_id::text), '{}'::text[])
FROM public.device_usage du
WHERE du."timestamp" >= pg_catalog.now() - INTERVAL '30 days';

INSERT INTO expected_results (query_name, result_rows)
SELECT 'daily_build_time', COALESCE(array_agg(DISTINCT bt.app_id::text ORDER BY bt.app_id::text), '{}'::text[])
FROM public.daily_build_time bt
WHERE bt.date >= (pg_catalog.now() - INTERVAL '30 days')::date;

RESET enable_indexscan;
RESET enable_indexonlyscan;
RESET enable_bitmapscan;

SELECT is(
  (SELECT result_rows FROM actual_results WHERE query_name = 'daily_version'),
  (SELECT result_rows FROM expected_results WHERE query_name = 'daily_version'),
  'daily_version indexed query matches sequential scan result'
);

SELECT is(
  (SELECT result_rows FROM actual_results WHERE query_name = 'daily_mau'),
  (SELECT result_rows FROM expected_results WHERE query_name = 'daily_mau'),
  'daily_mau indexed query matches sequential scan result'
);

SELECT is(
  (SELECT result_rows FROM actual_results WHERE query_name = 'device_usage'),
  (SELECT result_rows FROM expected_results WHERE query_name = 'device_usage'),
  'device_usage indexed query matches sequential scan result'
);

SELECT is(
  (SELECT result_rows FROM actual_results WHERE query_name = 'daily_build_time'),
  (SELECT result_rows FROM expected_results WHERE query_name = 'daily_build_time'),
  'daily_build_time indexed query matches sequential scan result'
);

-- 5. End-to-end functional checks for process_daily_fail_ratio_email() and
--    process_cron_stats_jobs().
DO $$
DECLARE
  v_org_id uuid := '13600000-0000-4000-8000-000000000001'::uuid;
  v_user_id uuid;
BEGIN
  SELECT u.id INTO v_user_id FROM auth.users AS u LIMIT 1;
  IF v_user_id IS NULL THEN
    v_user_id := '13600000-0000-4000-8000-000000000002'::uuid;
    INSERT INTO auth.users (id, email)
    VALUES (v_user_id, 'cron-index-owner@example.com');
  END IF;

  PERFORM pgmq.purge_queue('cron_email');
  DELETE FROM pgmq.q_cron_stat_app;

  INSERT INTO public.orgs (id, created_by, name, management_email)
  VALUES (v_org_id, v_user_id, 'pgTAP 136 Fail Ratio Org', 'cron-index-test@example.com');

  INSERT INTO public.apps (app_id, name, owner_org, user_id, icon_url)
  VALUES
    ('com.pgtap136.highfail', 'High Fail App', v_org_id, v_user_id, ''),
    ('com.pgtap136.lowfail', 'Low Fail App', v_org_id, v_user_id, ''),
    ('com.pgtap136.lowinstall', 'Low Install App', v_org_id, v_user_id, ''),
    ('com.pgtap136.oldfail', 'Old Fail App', v_org_id, v_user_id, ''),
    ('com.pgtap136.mau.active', 'MAU Active App', v_org_id, v_user_id, ''),
    ('com.pgtap136.mau.zero', 'MAU Zero App', v_org_id, v_user_id, ''),
    ('com.pgtap136.du.active', 'DU Active App', v_org_id, v_user_id, ''),
    ('com.pgtap136.du.stale', 'DU Stale App', v_org_id, v_user_id, ''),
    ('com.pgtap136.bt.active', 'BT Active App', v_org_id, v_user_id, ''),
    ('com.pgtap136.bt.stale', 'BT Stale App', v_org_id, v_user_id, '');

  INSERT INTO public.daily_version (date, app_id, version_name, get, fail, install, uninstall)
  VALUES
    -- High fail ratio yesterday (40% across two versions, 20 installs >= 10) -> MUST queue
    (CURRENT_DATE - 1, 'com.pgtap136.highfail', '1.0.0', 25, 5, 10, 0),
    (CURRENT_DATE - 1, 'com.pgtap136.highfail', '1.0.1', 25, 3, 10, 0),
    -- Low fail ratio yesterday (10%, 20 installs) -> must NOT queue
    (CURRENT_DATE - 1, 'com.pgtap136.lowfail', '1.0.0', 30, 2, 20, 0),
    -- Below minimum install threshold yesterday (50% fail, 8 installs < 10) -> must NOT queue
    (CURRENT_DATE - 1, 'com.pgtap136.lowinstall', '1.0.0', 10, 4, 8, 0),
    -- High fail ratio 2 days ago (not yesterday) -> must NOT queue
    (CURRENT_DATE - 2, 'com.pgtap136.oldfail', '1.0.0', 30, 15, 20, 0);

  INSERT INTO public.daily_mau (app_id, date, mau)
  VALUES
    ('com.pgtap136.mau.active', CURRENT_DATE - 5, 42),
    ('com.pgtap136.mau.zero', CURRENT_DATE - 5, 0);

  INSERT INTO public.device_usage (device_id, app_id, "timestamp", org_id, version_build, platform)
  VALUES
    ('pgtap136-du-1', 'com.pgtap136.du.active', (now() AT TIME ZONE 'UTC') - INTERVAL '5 days', v_org_id::text, '1.0.0', 'ios'),
    ('pgtap136-du-2', 'com.pgtap136.du.stale', (now() AT TIME ZONE 'UTC') - INTERVAL '45 days', v_org_id::text, '1.0.0', 'ios');

  INSERT INTO public.daily_build_time (app_id, date, build_time_unit, build_count)
  VALUES
    ('com.pgtap136.bt.active', CURRENT_DATE - 5, 30, 1),
    ('com.pgtap136.bt.stale', CURRENT_DATE - 45, 30, 1);

  PERFORM public.process_daily_fail_ratio_email();
  PERFORM public.process_cron_stats_jobs();
END;
$$;

SELECT is(
  (
    SELECT COALESCE(
      array_agg(
        (m.message->'payload'->>'appId') || ':' ||
        (m.message->'payload'->>'totalInstalls') || ':' ||
        (m.message->'payload'->>'totalFails') || ':' ||
        (m.message->'payload'->>'failPercentage')
        ORDER BY m.message->'payload'->>'appId'
      ),
      '{}'::text[]
    )
    FROM pgmq.q_cron_email AS m
    WHERE m.message->'payload'->>'type' = 'daily_fail_ratio'
      AND (m.message->'payload'->>'appId') LIKE 'com.pgtap136.%'
  ),
  ARRAY['com.pgtap136.highfail:20:8:40.00'],
  'process_daily_fail_ratio_email queues only the qualifying yesterday high-fail app'
);

SELECT is(
  (
    SELECT COALESCE(
      array_agg(m.message->'payload'->>'appId' ORDER BY m.message->'payload'->>'appId'),
      '{}'::text[]
    )
    FROM pgmq.q_cron_stat_app AS m
    WHERE (m.message->'payload'->>'appId') LIKE 'com.pgtap136.%'
  ),
  ARRAY[
    'com.pgtap136.bt.active',
    'com.pgtap136.du.active',
    'com.pgtap136.mau.active'
  ],
  'process_cron_stats_jobs queues only recently active daily_mau (mau > 0), device_usage, and daily_build_time apps'
);

SELECT * FROM finish();

ROLLBACK;
