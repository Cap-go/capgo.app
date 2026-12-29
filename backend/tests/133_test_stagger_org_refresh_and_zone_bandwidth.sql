BEGIN;

SELECT plan(13);

SELECT ok(
  (
    SELECT p.prosecdef
      AND p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.request_org_chart_refresh(uuid)'::pg_catalog.regprocedure
  ),
  'request_org_chart_refresh is SECURITY DEFINER with empty search_path'
);

SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.request_org_chart_refresh(uuid)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('authenticated', 'public.request_org_chart_refresh(uuid)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.request_org_chart_refresh(uuid)', 'EXECUTE'),
  'request_org_chart_refresh is executable by authenticated and service_role only'
);

SELECT ok(
  (
    SELECT p.prosecdef
      AND p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.enqueue_zone_bandwidth_jobs(date, date)'::pg_catalog.regprocedure
  ),
  'enqueue_zone_bandwidth_jobs is SECURITY DEFINER with empty search_path'
);

SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.enqueue_zone_bandwidth_jobs(date, date)', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.enqueue_zone_bandwidth_jobs(date, date)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.enqueue_zone_bandwidth_jobs(date, date)', 'EXECUTE'),
  'enqueue_zone_bandwidth_jobs is executable by service_role only'
);

-- Set up isolated org with 25 stale apps for request_org_chart_refresh tests.
DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM pgmq.q_cron_bandwidth_zone;

CREATE TEMP TABLE test_stagger_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000133'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.stagger133'::text AS prefix,
  (pg_catalog.timezone('UTC', pg_catalog.now()))::date - 10 AS test_day;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Stagger Queue Test Org 133', 'stagger133@example.com'
FROM test_stagger_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT
  ctx.org_id,
  ctx.prefix || '.app' || pg_catalog.lpad(gs::text, 2, '0'),
  '',
  'Stagger App ' || gs::text,
  ctx.user_id
FROM test_stagger_ctx ctx
CROSS JOIN pg_catalog.generate_series(1, 25) AS gs;

CREATE TEMP TABLE first_org_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT is(
  (SELECT queued_count FROM first_org_refresh),
  25,
  'request_org_chart_refresh queues all 25 stale apps'
);

SELECT is(
  (SELECT skipped_count FROM first_org_refresh),
  0,
  'request_org_chart_refresh skips 0 apps on initial run'
);

CREATE TEMP TABLE first_org_slots AS
WITH ordered AS (
  SELECT
    q.msg_id,
    q.vt,
    EXTRACT(EPOCH FROM (q.vt - q.enqueued_at))::float AS delay_seconds,
    EXTRACT(SECOND FROM q.vt)::float AS vt_second,
    EXTRACT(EPOCH FROM q.vt)::float AS vt_epoch,
    ((pg_catalog.row_number() OVER (ORDER BY q.msg_id) - 1) / 10)::int AS slot
  FROM pgmq.q_cron_stat_app q
  JOIN test_stagger_ctx ctx
    ON q.message->'payload'->>'orgId' = ctx.org_id::text
)
SELECT * FROM ordered;

SELECT is(
  (
    SELECT pg_catalog.array_agg(cnt ORDER BY slot)
    FROM (SELECT slot, pg_catalog.count(*)::int AS cnt FROM first_org_slots GROUP BY slot) s
  ),
  ARRAY[10, 10, 5],
  'request_org_chart_refresh splits 25 apps into slots of 10, 10, 5'
);

SELECT ok(
  (
    SELECT
      bool_and(delay_seconds >= -1 AND delay_seconds <= 5) FILTER (WHERE slot = 0)
      AND bool_and(delay_seconds >= 9 AND (vt_second >= 58 OR vt_second <= 2)) FILTER (WHERE slot = 1)
      AND (
        abs(
          ((pg_catalog.min(vt_epoch) FILTER (WHERE slot = 2)) - (pg_catalog.min(vt_epoch) FILTER (WHERE slot = 1))) - 60
        ) <= 2
      )
      AND (
        (pg_catalog.max(vt_epoch) FILTER (WHERE slot = 1)) - (pg_catalog.min(vt_epoch) FILTER (WHERE slot = 1)) <= 1
      )
    FROM first_org_slots
  ),
  'request_org_chart_refresh keeps slot 0 immediate and aligns later slots to 1-minute boundaries'
);

CREATE TEMP TABLE second_org_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT is(
  (SELECT queued_count FROM second_org_refresh),
  0,
  'immediate repeat request_org_chart_refresh queues 0 apps'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM first_org_slots before_s
    JOIN pgmq.q_cron_stat_app after_q ON after_q.msg_id = before_s.msg_id
    WHERE after_q.vt IS DISTINCT FROM before_s.vt
  ),
  'immediate repeat request_org_chart_refresh preserves parked message visibility timestamps'
);

-- Cron-parked promotion: pull forward a far-future cron message without pushing
-- back an already-earlier message.
DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM public.app_stats_refresh_state
WHERE app_id IN (SELECT app_id FROM public.apps WHERE owner_org = (SELECT org_id FROM test_stagger_ctx));
DELETE FROM public.org_stats_refresh_state
WHERE org_id = (SELECT org_id FROM test_stagger_ctx);

INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
SELECT a.app_id, a.owner_org, pg_catalog.timezone('UTC', pg_catalog.clock_timestamp())
FROM public.apps a
JOIN test_stagger_ctx ctx ON a.owner_org = ctx.org_id;

-- Send slot-0..10-like parked cron jobs far in the future (+1800s), except app01 at +20s.
SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object('appId', a.app_id, 'orgId', a.owner_org, 'todayOnly', false)
  ),
  CASE WHEN a.app_id LIKE '%.app01' THEN 20 ELSE 1800 END
)
FROM public.apps a
JOIN test_stagger_ctx ctx ON a.owner_org = ctx.org_id
WHERE a.app_id <= ctx.prefix || '.app12'
ORDER BY a.app_id;

-- Mark apps 13..25 as freshly updated so only apps 01..12 are candidates.
UPDATE public.app_stats_refresh_state s
SET stats_updated_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp())
FROM test_stagger_ctx ctx
WHERE s.owner_org = ctx.org_id
  AND s.app_id > ctx.prefix || '.app12';

CREATE TEMP TABLE promote_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT ok(
  (
    SELECT r.queued_count = 12
      AND EXISTS (
        SELECT 1 FROM pgmq.q_cron_stat_app q
        WHERE q.message->'payload'->>'appId' = ctx.prefix || '.app01'
          AND q.vt <= pg_catalog.clock_timestamp()
      )
      AND (
        SELECT pg_catalog.count(*)::int = 2
        FROM pgmq.q_cron_stat_app q
        WHERE q.message->'payload'->>'appId' IN (ctx.prefix || '.app11', ctx.prefix || '.app12')
          AND q.vt <= pg_catalog.clock_timestamp() + INTERVAL '75 seconds'
          AND q.vt > pg_catalog.clock_timestamp() + INTERVAL '5 seconds'
      )
    FROM promote_refresh r
    CROSS JOIN test_stagger_ctx ctx
  ),
  'request_org_chart_refresh promotes cron-parked apps into staggered slots of 10/min'
);

-- Verify already-near-term cron job in slot 1 is never pushed back.
DELETE FROM pgmq.q_cron_stat_app;
DELETE FROM public.app_stats_refresh_state
WHERE owner_org = (SELECT org_id FROM test_stagger_ctx);
DELETE FROM public.org_stats_refresh_state
WHERE org_id = (SELECT org_id FROM test_stagger_ctx);

INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
SELECT a.app_id, a.owner_org, pg_catalog.timezone('UTC', pg_catalog.clock_timestamp())
FROM public.apps a
JOIN test_stagger_ctx ctx ON a.owner_org = ctx.org_id
WHERE a.app_id <= ctx.prefix || '.app11';

UPDATE public.app_stats_refresh_state s
SET stats_updated_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp())
FROM test_stagger_ctx ctx
WHERE s.owner_org = ctx.org_id
  AND s.app_id > ctx.prefix || '.app11';

SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object('appId', a.app_id, 'orgId', a.owner_org, 'todayOnly', false)
  ),
  CASE WHEN a.app_id LIKE '%.app11' THEN 5 ELSE 1800 END
)
FROM public.apps a
JOIN test_stagger_ctx ctx ON a.owner_org = ctx.org_id
WHERE a.app_id <= ctx.prefix || '.app11'
ORDER BY a.app_id;

CREATE TEMP TABLE app11_before AS
SELECT q.vt
FROM pgmq.q_cron_stat_app q
JOIN test_stagger_ctx ctx ON q.message->'payload'->>'appId' = ctx.prefix || '.app11';

SELECT public.request_org_chart_refresh(org_id) FROM test_stagger_ctx;

SELECT is(
  (
    SELECT q.vt
    FROM pgmq.q_cron_stat_app q
    JOIN test_stagger_ctx ctx ON q.message->'payload'->>'appId' = ctx.prefix || '.app11'
  ),
  (SELECT vt FROM app11_before),
  'request_org_chart_refresh never delays a parked message earlier than its assigned slot'
);

-- Zone bandwidth staggering (2/min) and appending after pre-existing parked backlog.
DELETE FROM pgmq.q_cron_bandwidth_zone;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT
  ctx.org_id,
  ctx.prefix || '.bw' || pg_catalog.lpad(gs::text, 3, '0'),
  '',
  'BW App ' || gs::text,
  ctx.user_id
FROM test_stagger_ctx ctx
CROSS JOIN pg_catalog.generate_series(1, 200) AS gs;

INSERT INTO public.daily_mau (app_id, date, mau)
SELECT
  ctx.prefix || '.bw' || pg_catalog.lpad(gs::text, 3, '0'),
  ctx.test_day,
  1
FROM test_stagger_ctx ctx
CROSS JOIN pg_catalog.generate_series(1, 200) AS gs;

-- Park an unrelated unread job 20 minutes out before enqueueing 5 messages for test_day.
CREATE TEMP TABLE existing_bw_parked AS
SELECT
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', ((SELECT test_day FROM test_stagger_ctx) - 30)::text,
        'apps', '[]'::jsonb
      )
    ),
    1200
  ) AS msg_id;

SELECT public.enqueue_zone_bandwidth_jobs(test_day, test_day + 1) FROM test_stagger_ctx;

SELECT ok(
  (
    WITH existing AS (
      SELECT q.vt AS max_vt
      FROM pgmq.q_cron_bandwidth_zone q
      JOIN existing_bw_parked e ON q.msg_id = e.msg_id
    ),
    newly_sent AS (
      SELECT
        q.msg_id,
        q.vt,
        EXTRACT(EPOCH FROM q.vt)::float AS vt_epoch,
        EXTRACT(SECOND FROM q.vt)::float AS vt_second,
        ((pg_catalog.row_number() OVER (ORDER BY q.msg_id) - 1) / 2)::int AS slot
      FROM pgmq.q_cron_bandwidth_zone q
      JOIN test_stagger_ctx ctx ON q.message->'payload'->>'date' = ctx.test_day::text
    ),
    expected AS (
      SELECT pg_catalog.date_trunc('minute', existing.max_vt + INTERVAL '10 seconds') + INTERVAL '1 minute' AS start_minute
      FROM existing
    )
    SELECT
      (SELECT pg_catalog.count(*)::int FROM newly_sent) >= 5
      AND bool_and(
        abs(ns.vt_epoch - EXTRACT(EPOCH FROM (e.start_minute + pg_catalog.make_interval(mins => ns.slot)))::float) <= 2
        AND (ns.vt_second >= 58 OR ns.vt_second <= 2)
      )
    FROM newly_sent ns
    CROSS JOIN expected e
  ),
  'enqueue_zone_bandwidth_jobs appends 2/min minute-aligned slots after existing parked backlog'
);

SELECT * FROM finish();

ROLLBACK;
