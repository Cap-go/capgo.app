BEGIN;

SELECT plan(36);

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
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;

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

CREATE TEMP TABLE first_org_before AS
SELECT pg_catalog.clock_timestamp() AS called_at;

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
    EXTRACT(EPOCH FROM (q.vt - b.called_at))::float AS delay_seconds,
    EXTRACT(SECOND FROM q.vt)::float AS vt_second,
    EXTRACT(EPOCH FROM q.vt)::float AS vt_epoch,
    ((pg_catalog.row_number() OVER (ORDER BY q.msg_id) - 1) / 10)::int AS slot
  FROM pgmq.q_cron_stat_app q
  JOIN test_stagger_ctx ctx
    ON q.message->'payload'->>'orgId' = ctx.org_id::text
  CROSS JOIN first_org_before b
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

-- Simulate a long manual refresh > 5 minutes in:
-- apps 01..10 already completed during this manual generation, while apps 11..25
-- are still queued. An intervening process_cron_stats_jobs() run must not
-- rewrite stats_refresh_requested_at on parked jobs, and a repeat org refresh
-- must neither re-enqueue apps 01..10 nor pull forward apps 11..25.
INSERT INTO public.app_versions (app_id, name, owner_org)
SELECT a.app_id, '1.0.0', a.owner_org
FROM public.apps a
JOIN test_stagger_ctx ctx ON a.owner_org = ctx.org_id;

UPDATE public.org_stats_refresh_state os
SET manual_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '7 minutes'
FROM test_stagger_ctx ctx
WHERE os.org_id = ctx.org_id;

UPDATE public.app_stats_refresh_state s
SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '7 minutes',
    stats_updated_at = CASE
      WHEN s.app_id <= ctx.prefix || '.app10'
      THEN pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '6 minutes'
      ELSE NULL
    END
FROM test_stagger_ctx ctx
WHERE s.owner_org = ctx.org_id;

DELETE FROM pgmq.q_cron_stat_app q
USING test_stagger_ctx ctx
WHERE q.message->'payload'->>'orgId' = ctx.org_id::text
  AND q.message->'payload'->>'appId' <= ctx.prefix || '.app10';

CREATE TEMP TABLE parked_manual_before AS
SELECT
  q.msg_id,
  q.vt,
  s.app_id,
  s.stats_refresh_requested_at
FROM pgmq.q_cron_stat_app q
JOIN public.app_stats_refresh_state s
  ON s.app_id = q.message->'payload'->>'appId'
JOIN test_stagger_ctx ctx
  ON q.message->'payload'->>'orgId' = ctx.org_id::text;

CREATE TEMP TABLE mid_stagger_org_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT ok(
  (
    SELECT r.queued_count = 0
      AND NOT EXISTS (
        SELECT 1
        FROM pgmq.q_cron_stat_app q
        JOIN test_stagger_ctx ctx ON q.message->'payload'->>'orgId' = ctx.org_id::text
        WHERE q.message->'payload'->>'appId' <= ctx.prefix || '.app10'
      )
    FROM mid_stagger_org_refresh r
  ),
  'repeat request_org_chart_refresh after TTL skips apps already finished in the active manual generation'
);

SELECT public.process_cron_stats_jobs();

CREATE TEMP TABLE after_cron_org_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM parked_manual_before b
    JOIN public.app_stats_refresh_state s ON s.app_id = b.app_id
    WHERE s.stats_refresh_requested_at IS DISTINCT FROM b.stats_refresh_requested_at
  )
  AND NOT EXISTS (
    SELECT 1
    FROM parked_manual_before b
    JOIN pgmq.q_cron_stat_app q ON q.msg_id = b.msg_id
    WHERE q.vt IS DISTINCT FROM b.vt
  )
  AND (SELECT queued_count = 0 FROM after_cron_org_refresh),
  'process_cron_stats_jobs preserves parked manual request timestamps and repeat org refresh preserves their vt'
);

-- Adding/queueing a new app mid-stagger advances org.manual_refresh_requested_at;
-- v_pending_manual_since must stay anchored to the oldest pending manual job so
-- already-completed apps (01..10) are not re-enqueued.
DELETE FROM pgmq.q_cron_stat_app q
USING test_stagger_ctx ctx
WHERE q.message->'payload'->>'orgId' = ctx.org_id::text
  AND q.message->'payload'->>'appId' <= ctx.prefix || '.app10';

UPDATE public.app_stats_refresh_state s
SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '7 minutes'
FROM test_stagger_ctx ctx
WHERE s.owner_org = ctx.org_id
  AND s.app_id <= ctx.prefix || '.app10';

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT ctx.org_id, ctx.prefix || '.app26', '', 'Stagger App 26', ctx.user_id
FROM test_stagger_ctx ctx;

CREATE TEMP TABLE join_mid_stagger_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

CREATE TEMP TABLE post_join_org_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT ok(
  (SELECT r.queued_app_ids = ARRAY[(SELECT prefix || '.app26' FROM test_stagger_ctx)]::character varying[] FROM join_mid_stagger_refresh r)
  AND (SELECT r.queued_count = 0 FROM post_join_org_refresh r)
  AND NOT EXISTS (
    SELECT 1
    FROM pgmq.q_cron_stat_app q
    JOIN test_stagger_ctx ctx ON q.message->'payload'->>'orgId' = ctx.org_id::text
    WHERE q.message->'payload'->>'appId' <= ctx.prefix || '.app10'
  ),
  'request_org_chart_refresh keeps generation boundary anchored when a new app joins mid-stagger'
);

SELECT ok(
  (
    SELECT
      abs(EXTRACT(EPOCH FROM (q.vt - parked.max_vt))) <= 2
      AND (EXTRACT(SECOND FROM q.vt) >= 58 OR EXTRACT(SECOND FROM q.vt) <= 2)
    FROM pgmq.q_cron_stat_app q
    JOIN test_stagger_ctx ctx
      ON q.message->'payload'->>'appId' = ctx.prefix || '.app26'
    CROSS JOIN (
      SELECT pg_catalog.max(vt) AS max_vt
      FROM parked_manual_before
    ) AS parked
  ),
  'request_org_chart_refresh packs newly queued apps into the existing partial tail manual slot'
);

-- Simulate all originally queued apps (app11..app25) finishing while app26
-- remains queued: manualGenerationStartedAt keeps the boundary anchored so
-- app01..app10 are still skipped.
UPDATE public.app_stats_refresh_state s
SET stats_updated_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '1 minute'
FROM test_stagger_ctx ctx
WHERE s.owner_org = ctx.org_id
  AND s.app_id BETWEEN ctx.prefix || '.app11' AND ctx.prefix || '.app25';

DELETE FROM pgmq.q_cron_stat_app q
USING test_stagger_ctx ctx
WHERE q.message->'payload'->>'orgId' = ctx.org_id::text
  AND q.message->'payload'->>'appId' BETWEEN ctx.prefix || '.app11' AND ctx.prefix || '.app25';

CREATE TEMP TABLE after_original_drained_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT ok(
  (SELECT r.queued_count = 0 FROM after_original_drained_refresh r)
  AND NOT EXISTS (
    SELECT 1
    FROM pgmq.q_cron_stat_app q
    JOIN test_stagger_ctx ctx ON q.message->'payload'->>'orgId' = ctx.org_id::text
    WHERE q.message->'payload'->>'appId' <= ctx.prefix || '.app10'
  ),
  'request_org_chart_refresh keeps generation boundary anchored after originally queued apps finish'
);

-- An expired generation anchor (> ceil(26/10) + 10 = 13 min) releases healthy
-- apps so overlapping failing apps cannot block manual refreshes indefinitely.
UPDATE public.app_stats_refresh_state s
SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '30 minutes'
FROM test_stagger_ctx ctx
WHERE s.owner_org = ctx.org_id
  AND s.app_id = ctx.prefix || '.app26';

UPDATE pgmq.q_cron_stat_app q
SET message = pg_catalog.jsonb_set(
  q.message,
  ARRAY['payload', 'manualGenerationStartedAt'],
  pg_catalog.to_jsonb(
    pg_catalog.to_char(
      pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '30 minutes',
      'YYYY-MM-DD"T"HH24:MI:SS.US'
    )
  ),
  true
)
FROM test_stagger_ctx ctx
WHERE q.message->'payload'->>'orgId' = ctx.org_id::text
  AND q.message->'payload'->>'appId' = ctx.prefix || '.app26';

CREATE TEMP TABLE expired_anchor_refresh AS
SELECT r.*
FROM test_stagger_ctx ctx
CROSS JOIN LATERAL public.request_org_chart_refresh(ctx.org_id) AS r;

SELECT ok(
  (SELECT r.queued_count >= 10 FROM expired_anchor_refresh r)
  AND EXISTS (
    SELECT 1
    FROM pgmq.q_cron_stat_app q
    JOIN test_stagger_ctx ctx ON q.message->'payload'->>'orgId' = ctx.org_id::text
    WHERE q.message->'payload'->>'appId' <= ctx.prefix || '.app10'
  ),
  'request_org_chart_refresh releases healthy apps once generation anchor exceeds max age'
);

DELETE FROM public.apps a
USING test_stagger_ctx ctx
WHERE a.owner_org = ctx.org_id
  AND a.app_id = ctx.prefix || '.app26';

-- Cron-parked promotion: pull forward a far-future cron message without pushing
-- back an already-earlier message.
DELETE FROM pgmq.q_cron_stat_app;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;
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
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;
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

-- Park an unrelated unread job 20 minutes out before enqueueing explicit backfill for test_day.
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

-- Hourly run goes ahead of parked historical backfill and slides it forward.
DELETE FROM pgmq.q_cron_bandwidth_zone;

INSERT INTO public.daily_mau (app_id, date, mau)
SELECT
  ctx.prefix || '.bw001',
  (pg_catalog.timezone('UTC', pg_catalog.now()))::date,
  1
FROM test_stagger_ctx ctx
ON CONFLICT (app_id, date) DO NOTHING;

CREATE TEMP TABLE hist_backfill_msg AS
SELECT
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text,
        'apps', '[]'::jsonb
      )
    ),
    1200
  ) AS msg_id;

CREATE TEMP TABLE hist_backfill_before AS
SELECT q.vt
FROM pgmq.q_cron_bandwidth_zone q
JOIN hist_backfill_msg h ON q.msg_id = h.msg_id;

CREATE TEMP TABLE hourly_bw_before AS
SELECT pg_catalog.clock_timestamp() AS called_at;

CREATE TEMP TABLE hourly_bw_sent AS
SELECT public.enqueue_zone_bandwidth_jobs() AS sent;

SELECT ok(
  (
    SELECT
      s.sent >= 1
      AND EXISTS (
        SELECT 1
        FROM pgmq.q_cron_bandwidth_zone q
        CROSS JOIN hourly_bw_before b
        WHERE (q.message->'payload'->>'date') = (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text
          AND EXTRACT(EPOCH FROM (q.vt - b.called_at)) BETWEEN -1 AND 5
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (q.vt - hb.vt)) - (pg_catalog.ceil(s.sent / 2.0) * 60)) <= 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN hist_backfill_msg h ON q.msg_id = h.msg_id
        CROSS JOIN hist_backfill_before hb
      )
    FROM hourly_bw_sent s
  ),
  'hourly enqueue_zone_bandwidth_jobs schedules today immediately and slides future parked backfill forward'
);

-- Re-run backfill on today/yesterday (backfill: true) + delayed historical retry
-- (read_ct = 1, +300s): hourly schedules a fresh non-backfill today message
-- immediately and shifts backfill & delayed retry forward.
DELETE FROM pgmq.q_cron_bandwidth_zone;

CREATE TEMP TABLE rerun_bw_ids AS
SELECT
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text,
        'apps', '[]'::jsonb,
        'backfill', true
      )
    ),
    1200
  ) AS today_backfill_id,
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text,
        'apps', '[]'::jsonb,
        'backfill', true
      )
    ),
    300
  ) AS delayed_retry_id;

UPDATE pgmq.q_cron_bandwidth_zone q
SET read_ct = 1
FROM rerun_bw_ids r
WHERE q.msg_id = r.delayed_retry_id;

CREATE TEMP TABLE rerun_bw_before AS
SELECT q.msg_id, q.vt
FROM pgmq.q_cron_bandwidth_zone q
CROSS JOIN rerun_bw_ids r
WHERE q.msg_id IN (r.today_backfill_id, r.delayed_retry_id);

CREATE TEMP TABLE rerun_hourly_before AS
SELECT pg_catalog.clock_timestamp() AS called_at;

CREATE TEMP TABLE rerun_hourly_sent AS
SELECT public.enqueue_zone_bandwidth_jobs() AS sent;

SELECT ok(
  (
    SELECT
      s.sent >= 1
      AND EXISTS (
        SELECT 1
        FROM pgmq.q_cron_bandwidth_zone q
        CROSS JOIN rerun_hourly_before b
        WHERE (q.message->'payload'->>'date') = (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text
          AND COALESCE((q.message->'payload'->>'backfill')::boolean, false) = false
          AND EXTRACT(EPOCH FROM (q.vt - b.called_at)) BETWEEN -1 AND 5
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (q.vt - bf.vt)) - (pg_catalog.ceil(s.sent / 2.0) * 60)) <= 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN rerun_bw_ids r ON q.msg_id = r.today_backfill_id
        JOIN rerun_bw_before bf ON bf.msg_id = r.today_backfill_id
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (q.vt - bf.vt)) - (pg_catalog.ceil(s.sent / 2.0) * 60)) <= 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN rerun_bw_ids r ON q.msg_id = r.delayed_retry_id
        JOIN rerun_bw_before bf ON bf.msg_id = r.delayed_retry_id
      )
    FROM rerun_hourly_sent s
  ),
  'hourly enqueue_zone_bandwidth_jobs precedes same-day backfill and shifts delayed retries forward'
);

-- With a previously read message due within 150s (near_retry_id, read_ct = 1, +90s)
-- alongside same-day backfill (+1200s) and delayed retry (+300s): near_retry_id's
-- vt is preserved, hourly reserves capacity past it on a minute boundary, and
-- backfill & delayed retry still shift forward.
DELETE FROM pgmq.q_cron_bandwidth_zone;

CREATE TEMP TABLE near_retry_bw_ids AS
SELECT
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text,
        'apps', '[]'::jsonb,
        'backfill', true
      )
    ),
    1200
  ) AS today_backfill_id,
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text,
        'apps', '[]'::jsonb,
        'backfill', true
      )
    ),
    300
  ) AS delayed_retry_id,
  pgmq.send(
    'cron_bandwidth_zone',
    pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text,
        'apps', '[]'::jsonb,
        'backfill', true
      )
    ),
    90
  ) AS near_retry_id;

UPDATE pgmq.q_cron_bandwidth_zone q
SET read_ct = 1
FROM near_retry_bw_ids r
WHERE q.msg_id IN (r.delayed_retry_id, r.near_retry_id);

CREATE TEMP TABLE near_retry_bw_before AS
SELECT q.msg_id, q.vt
FROM pgmq.q_cron_bandwidth_zone q
CROSS JOIN near_retry_bw_ids r
WHERE q.msg_id IN (r.today_backfill_id, r.delayed_retry_id, r.near_retry_id);

CREATE TEMP TABLE near_retry_hourly_sent AS
SELECT public.enqueue_zone_bandwidth_jobs() AS sent;

SELECT ok(
  (
    SELECT
      s.sent >= 1
      AND EXISTS (
        SELECT 1
        FROM pgmq.q_cron_bandwidth_zone q
        CROSS JOIN near_retry_bw_ids r
        JOIN near_retry_bw_before nr ON nr.msg_id = r.near_retry_id
        WHERE (q.message->'payload'->>'date') = (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text
          AND COALESCE((q.message->'payload'->>'backfill')::boolean, false) = false
          AND EXTRACT(EPOCH FROM (q.vt - nr.vt)) BETWEEN 60 AND 135
          AND (EXTRACT(SECOND FROM q.vt) >= 58 OR EXTRACT(SECOND FROM q.vt) <= 2)
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (q.vt - bf.vt)) - (pg_catalog.ceil(s.sent / 2.0) * 60)) <= 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN near_retry_bw_ids r ON q.msg_id = r.today_backfill_id
        JOIN near_retry_bw_before bf ON bf.msg_id = r.today_backfill_id
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (q.vt - bf.vt)) - (pg_catalog.ceil(s.sent / 2.0) * 60)) <= 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN near_retry_bw_ids r ON q.msg_id = r.delayed_retry_id
        JOIN near_retry_bw_before bf ON bf.msg_id = r.delayed_retry_id
      )
      AND (
        SELECT q.vt = bf.vt
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN near_retry_bw_ids r ON q.msg_id = r.near_retry_id
        JOIN near_retry_bw_before bf ON bf.msg_id = r.near_retry_id
      )
    FROM near_retry_hourly_sent s
  ),
  'hourly enqueue_zone_bandwidth_jobs reserves capacity past retries due within 150s without altering their vt'
);

-- With 4 near retries (+85s, +145s) pushing start_minute forward, a delayed
-- backfill retry due at start_minute - 35s (> 150s remaining) slides forward
-- instead of sharing start_minute with two new hourly jobs.
DELETE FROM pgmq.q_cron_bandwidth_zone;

CREATE TEMP TABLE start_min_near_ids AS
SELECT
  pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true)), 85) AS near_1,
  pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true)), 85) AS near_2,
  pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true)), 145) AS near_3,
  pgmq.send('cron_bandwidth_zone', pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true)), 145) AS near_4;

CREATE TEMP TABLE start_min_expected AS
SELECT (
  CASE
    WHEN pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') = max_vt + INTERVAL '10 seconds'
    THEN max_vt + INTERVAL '10 seconds'
    ELSE pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') + INTERVAL '1 minute'
  END
) + INTERVAL '2 minutes' AS expected_start_minute
FROM (
  SELECT pg_catalog.max(q.vt) AS max_vt
  FROM pgmq.q_cron_bandwidth_zone q
) AS sub;

CREATE TEMP TABLE start_min_delayed_id AS
SELECT pgmq.send(
  'cron_bandwidth_zone',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_bandwidth_zone',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object(
      'date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text,
      'apps', '[]'::jsonb,
      'backfill', true
    )
  ),
  GREATEST(
    160,
    pg_catalog.floor(EXTRACT(EPOCH FROM (e.expected_start_minute - INTERVAL '35 seconds' - pg_catalog.clock_timestamp())))::integer
  )
) AS delayed_id
FROM start_min_expected e;

UPDATE pgmq.q_cron_bandwidth_zone
SET read_ct = 1;

CREATE TEMP TABLE start_min_before AS
SELECT q.msg_id, q.vt
FROM pgmq.q_cron_bandwidth_zone q;

CREATE TEMP TABLE start_min_hourly_sent AS
SELECT public.enqueue_zone_bandwidth_jobs() AS sent;

SELECT ok(
  (
    SELECT
      s.sent >= 1
      AND EXISTS (
        SELECT 1
        FROM pgmq.q_cron_bandwidth_zone q
        CROSS JOIN start_min_expected e
        WHERE (q.message->'payload'->>'date') = (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text
          AND COALESCE((q.message->'payload'->>'backfill')::boolean, false) = false
          AND abs(EXTRACT(EPOCH FROM (q.vt - e.expected_start_minute))) <= 2
      )
      AND (
        SELECT pg_catalog.count(*)::int = 4
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN start_min_before bf ON bf.msg_id = q.msg_id
        CROSS JOIN start_min_near_ids n
        WHERE q.msg_id IN (n.near_1, n.near_2, n.near_3, n.near_4)
          AND q.vt = bf.vt
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (q.vt - bf.vt)) - (pg_catalog.ceil(s.sent / 2.0) * 60)) <= 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN start_min_delayed_id d ON q.msg_id = d.delayed_id
        JOIN start_min_before bf ON bf.msg_id = d.delayed_id
      )
    FROM start_min_hourly_sent s
  ),
  'hourly enqueue_zone_bandwidth_jobs slides delayed retries inside start_minute while preserving near retries'
);

-- Overdue unread messages defer newly enqueued explicit backfill slots.
DELETE FROM pgmq.q_cron_bandwidth_zone;

SELECT pgmq.send_batch(
  'cron_bandwidth_zone',
  ARRAY[
    pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', '2026-01-01', 'apps', '[]'::jsonb)),
    pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'payload', pg_catalog.jsonb_build_object('date', '2026-01-02', 'apps', '[]'::jsonb))
  ],
  -120
);

CREATE TEMP TABLE overdue_bw_before AS
SELECT pg_catalog.clock_timestamp() AS called_at;

SELECT public.enqueue_zone_bandwidth_jobs(test_day, test_day + 1) FROM test_stagger_ctx;

SELECT ok(
  (
    SELECT bool_and(
      EXTRACT(EPOCH FROM (q.vt - b.called_at)) >= 9
      AND (EXTRACT(SECOND FROM q.vt) >= 58 OR EXTRACT(SECOND FROM q.vt) <= 2)
    )
    FROM pgmq.q_cron_bandwidth_zone q
    JOIN test_stagger_ctx ctx ON q.message->'payload'->>'date' = ctx.test_day::text
    CROSS JOIN overdue_bw_before b
  ),
  'enqueue_zone_bandwidth_jobs defers new slots behind overdue unread messages'
);

-- Bin-packing repeat manual refreshes: 2 initial apps + 20 apps added one by
-- one pack into 3 minute slots (<= 10 per slot, <= 195s tail), not 20+ minutes.
DELETE FROM pgmq.q_cron_stat_app;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;

CREATE TEMP TABLE pack_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000134'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.stagger134'::text AS prefix,
  pg_catalog.clock_timestamp() AS called_at;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Stagger Pack Test Org 134', 'stagger134@example.com'
FROM pack_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT
  ctx.org_id,
  ctx.prefix || '.app' || pg_catalog.lpad(gs::text, 2, '0'),
  '',
  'Pack App ' || gs::text,
  ctx.user_id
FROM pack_ctx ctx
CROSS JOIN pg_catalog.generate_series(1, 2) AS gs;

SELECT * FROM public.request_org_chart_refresh((SELECT org_id FROM pack_ctx));

DO $$
DECLARE
  v_org_id uuid := '00000000-0000-4000-8000-000000000134'::uuid;
  v_user_id uuid := '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid;
  v_i integer;
BEGIN
  FOR v_i IN 3..22 LOOP
    INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
    VALUES (v_org_id, 'com.test.stagger134.app' || pg_catalog.lpad(v_i::text, 2, '0'), '', 'Pack App ' || v_i::text, v_user_id);
    PERFORM * FROM public.request_org_chart_refresh(v_org_id);
  END LOOP;
END;
$$;

SELECT ok(
  (
    WITH org_msgs AS (
      SELECT
        q.vt,
        CASE
          WHEN q.vt <= c.called_at + INTERVAL '5 seconds' THEN pg_catalog.date_trunc('minute', c.called_at)
          ELSE pg_catalog.date_trunc('minute', q.vt + INTERVAL '10 seconds')
        END AS bucket
      FROM pgmq.q_cron_stat_app q
      JOIN pack_ctx c ON q.message->'payload'->>'orgId' = c.org_id::text
    ),
    buckets AS (
      SELECT bucket, pg_catalog.count(*)::int AS cnt
      FROM org_msgs
      GROUP BY bucket
    )
    SELECT
      (SELECT pg_catalog.count(*)::int FROM org_msgs) = 22
      AND (SELECT EXTRACT(EPOCH FROM (pg_catalog.max(vt) - c.called_at)) <= 195 FROM org_msgs, pack_ctx c GROUP BY c.called_at)
      AND (SELECT pg_catalog.max(cnt) <= 10 FROM buckets)
  ),
  'request_org_chart_refresh bin-packs 2 + 20 incremental apps into <= 10/min slots within 195s'
);

-- Unread historical backfills sitting at near_tick shift around reserved near
-- retries (+90s) AND the hourly slot instead of colliding with either.
DELETE FROM pgmq.q_cron_bandwidth_zone;

CREATE TEMP TABLE prestart_near_ids AS
SELECT send_batch AS msg_id
FROM pgmq.send_batch(
  'cron_bandwidth_zone',
  ARRAY[
    pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true)),
    pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true))
  ],
  90
);

UPDATE pgmq.q_cron_bandwidth_zone q
SET read_ct = 1
FROM prestart_near_ids n
WHERE q.msg_id = n.msg_id;

CREATE TEMP TABLE prestart_near_tick AS
SELECT
  CASE
    WHEN pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') = max_vt + INTERVAL '10 seconds'
    THEN max_vt + INTERVAL '10 seconds'
    ELSE pg_catalog.date_trunc('minute', max_vt + INTERVAL '10 seconds') + INTERVAL '1 minute'
  END AS near_tick
FROM (
  SELECT pg_catalog.max(q.vt) AS max_vt
  FROM pgmq.q_cron_bandwidth_zone q
) AS sub;

CREATE TEMP TABLE prestart_backfill_ids AS
SELECT send_batch AS msg_id
FROM pgmq.send_batch(
  'cron_bandwidth_zone',
  ARRAY[
    pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true)),
    pg_catalog.jsonb_build_object('function_name', 'cron_bandwidth_zone', 'function_type', 'cloudflare', 'payload', pg_catalog.jsonb_build_object('date', ((pg_catalog.timezone('UTC', pg_catalog.now()))::date - 30)::text, 'apps', '[]'::jsonb, 'backfill', true))
  ],
  (SELECT pg_catalog.floor(EXTRACT(EPOCH FROM (near_tick - pg_catalog.clock_timestamp())))::integer FROM prestart_near_tick)
);

CREATE TEMP TABLE prestart_before AS
SELECT q.msg_id, q.vt
FROM pgmq.q_cron_bandwidth_zone q;

CREATE TEMP TABLE prestart_hourly_sent AS
SELECT public.enqueue_zone_bandwidth_jobs() AS sent;

SELECT ok(
  (
    WITH today_job AS (
      SELECT pg_catalog.min(q.vt) AS vt
      FROM pgmq.q_cron_bandwidth_zone q
      WHERE (q.message->'payload'->>'date') = (pg_catalog.timezone('UTC', pg_catalog.now()))::date::text
        AND COALESCE((q.message->'payload'->>'backfill')::boolean, false) = false
    )
    SELECT
      s.sent >= 1
      AND (
        SELECT pg_catalog.count(*)::int = 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN prestart_near_ids n ON q.msg_id = n.msg_id
        JOIN prestart_before bf ON bf.msg_id = n.msg_id
        WHERE q.vt = bf.vt
      )
      AND (
        SELECT abs(EXTRACT(EPOCH FROM (t.vt - (nt.near_tick + INTERVAL '1 minute')))) <= 2
        FROM today_job t
        CROSS JOIN prestart_near_tick nt
      )
      AND (
        SELECT pg_catalog.count(*)::int = 2
        FROM pgmq.q_cron_bandwidth_zone q
        JOIN prestart_backfill_ids b ON q.msg_id = b.msg_id
        JOIN prestart_before bf ON bf.msg_id = b.msg_id
        CROSS JOIN today_job t
        WHERE q.vt >= t.vt + INTERVAL '55 seconds'
          AND abs(EXTRACT(EPOCH FROM (q.vt - bf.vt)) - ((1 + pg_catalog.ceil(s.sent / 2.0)) * 60)) <= 2
      )
    FROM prestart_hourly_sent s
  ),
  'hourly enqueue_zone_bandwidth_jobs shifts unread backfills at near_tick past both near retries and hourly slot'
);

-- Security: private.manual_stat_app_refresh_cursor has RLS enabled, no API role
-- privileges, and is outside logical replication publications.
SELECT ok(
  NOT pg_catalog.has_table_privilege('anon', 'private.manual_stat_app_refresh_cursor', 'SELECT,INSERT,UPDATE,DELETE')
  AND NOT pg_catalog.has_table_privilege('authenticated', 'private.manual_stat_app_refresh_cursor', 'SELECT,INSERT,UPDATE,DELETE')
  AND NOT pg_catalog.has_table_privilege('service_role', 'private.manual_stat_app_refresh_cursor', 'SELECT,INSERT,UPDATE,DELETE')
  AND (
    SELECT c.relrowsecurity
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'private' AND c.relname = 'manual_stat_app_refresh_cursor'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_publication_tables pt
    WHERE pt.schemaname = 'private' AND pt.tablename = 'manual_stat_app_refresh_cursor'
  ),
  'private.manual_stat_app_refresh_cursor is locked down and not replicated'
);

-- Cross-org shared 10/min budget: two orgs refreshing 15 stale apps each share
-- global slots so every minute bucket holds <= 10 messages (30 total).
DELETE FROM pgmq.q_cron_stat_app;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;

CREATE TEMP TABLE cross_org_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000135'::uuid AS org_a,
  '00000000-0000-4000-8000-000000000136'::uuid AS org_b,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  pg_catalog.clock_timestamp() AS called_at;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Cross Org Test ' || label, 'cross-' || label || '@example.com'
FROM cross_org_ctx,
LATERAL (VALUES (org_a, 'a'), (org_b, 'b')) AS t(org_id, label);

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT t.org_id, 'com.test.cross135.' || t.label || '.app' || pg_catalog.lpad(gs::text, 2, '0'), '', 'Cross App ' || gs::text, c.user_id
FROM cross_org_ctx c,
LATERAL (VALUES (c.org_a, 'a'), (c.org_b, 'b')) AS t(org_id, label)
CROSS JOIN pg_catalog.generate_series(1, 15) AS gs;

SELECT * FROM public.request_org_chart_refresh((SELECT org_a FROM cross_org_ctx));
SELECT * FROM public.request_org_chart_refresh((SELECT org_b FROM cross_org_ctx));

SELECT ok(
  (
    WITH msgs AS (
      SELECT
        CASE
          WHEN q.vt <= c.called_at + INTERVAL '5 seconds' THEN pg_catalog.date_trunc('minute', c.called_at)
          ELSE pg_catalog.date_trunc('minute', q.vt + INTERVAL '10 seconds')
        END AS bucket
      FROM pgmq.q_cron_stat_app q
      CROSS JOIN cross_org_ctx c
      WHERE q.message->'payload'->>'orgId' IN (c.org_a::text, c.org_b::text)
    ),
    buckets AS (
      SELECT bucket, pg_catalog.count(*)::int AS cnt
      FROM msgs
      GROUP BY bucket
    )
    SELECT
      (SELECT pg_catalog.count(*)::int FROM msgs) = 30
      AND (SELECT pg_catalog.max(cnt) <= 10 FROM buckets)
  ),
  'request_org_chart_refresh enforces a shared 10/min manual budget across organizations'
);

-- Durable minute-slot reservation: after 20 queued jobs (2 full slots) are
-- consumed/deleted, 3 new stale apps still defer to the next minute boundary
-- and advance slot_used to 3 even across the :50 rollover boundary.
DELETE FROM pgmq.q_cron_stat_app;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;

CREATE TEMP TABLE durable_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000137'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.durable137'::text AS prefix;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Durable Slot Test Org 137', 'durable137@example.com'
FROM durable_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT d.org_id, d.prefix || '.app' || pg_catalog.lpad(gs::text, 2, '0'), '', 'Durable App ' || gs::text, d.user_id
FROM durable_ctx d
CROSS JOIN pg_catalog.generate_series(1, 20) AS gs;

SELECT * FROM public.request_org_chart_refresh((SELECT org_id FROM durable_ctx));

-- Simulate full consumption within the same minute.
DELETE FROM pgmq.q_cron_stat_app;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT d.org_id, d.prefix || '.new' || gs::text, '', 'Durable New ' || gs::text, d.user_id
FROM durable_ctx d
CROSS JOIN pg_catalog.generate_series(1, 3) AS gs;

CREATE TEMP TABLE durable_before AS
SELECT pg_catalog.clock_timestamp() AS called_at;

SELECT * FROM public.request_org_chart_refresh((SELECT org_id FROM durable_ctx));

SELECT ok(
  (
    SELECT
      pg_catalog.count(*)::int = 3
      AND bool_and(
        EXTRACT(EPOCH FROM (q.vt - b.called_at)) >= 55
        AND (EXTRACT(SECOND FROM q.vt) >= 58 OR EXTRACT(SECOND FROM q.vt) <= 2)
      )
      AND (SELECT c.slot_used FROM private.manual_stat_app_refresh_cursor c WHERE c.id = true) = 3
    FROM pgmq.q_cron_stat_app q
    JOIN durable_ctx d ON q.message->'payload'->>'orgId' = d.org_id::text
    CROSS JOIN durable_before b
  ),
  'request_org_chart_refresh keeps minute-slot reservations durable after messages are consumed'
);

-- Test 30: get_org_stats_refresh_state security attributes and execute grants.
SELECT ok(
  (
    SELECT p.prosecdef AND p.proconfig = ARRAY['search_path=""']
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.get_org_stats_refresh_state(uuid)'::pg_catalog.regprocedure
  )
  AND NOT pg_catalog.has_function_privilege('anon', 'public.get_org_stats_refresh_state(uuid)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('authenticated', 'public.get_org_stats_refresh_state(uuid)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.get_org_stats_refresh_state(uuid)', 'EXECUTE'),
  'get_org_stats_refresh_state is SECURITY DEFINER with empty search_path and executable by authenticated/service_role only'
);

-- Test 31: a 1-app org parked behind a 60-app org returns and persists
-- scheduled_until reflecting the global wait and preserves it on repeat calls.
-- Clearing stats_refresh_scheduled_until on completion is covered in
-- tests/chart-refresh-rpc.test.ts (with an authenticated JWT).
DELETE FROM pgmq.q_cron_stat_app;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;

CREATE TEMP TABLE sched_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000138'::uuid AS big_org,
  '00000000-0000-4000-8000-000000000139'::uuid AS small_org,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  pg_catalog.clock_timestamp() AS called_at;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Sched Test ' || label, 'sched-' || label || '@example.com'
FROM sched_ctx,
LATERAL (VALUES (big_org, 'big'), (small_org, 'small')) AS t(org_id, label);

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT s.big_org, 'com.test.sched138.big.app' || pg_catalog.lpad(gs::text, 2, '0'), '', 'Sched Big ' || gs::text, s.user_id
FROM sched_ctx s
CROSS JOIN pg_catalog.generate_series(1, 60) AS gs;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT s.small_org, 'com.test.sched139.small.app01', '', 'Sched Small 1', s.user_id
FROM sched_ctx s;

SELECT * FROM public.request_org_chart_refresh((SELECT big_org FROM sched_ctx));

CREATE TEMP TABLE sched_first AS
SELECT r.requested_at, r.scheduled_until, r.queued_count
FROM sched_ctx s
CROSS JOIN LATERAL public.request_org_chart_refresh(s.small_org) AS r;

CREATE TEMP TABLE sched_repeat AS
SELECT r.requested_at, r.scheduled_until, r.queued_count
FROM sched_ctx s
CROSS JOIN LATERAL public.request_org_chart_refresh(s.small_org) AS r;

SELECT ok(
  (
    SELECT
      f.queued_count = 1
      AND f.scheduled_until >= pg_catalog.timezone('UTC', s.called_at) + INTERVAL '5 minutes'
      AND state.manual_refresh_scheduled_until = f.scheduled_until
      AND rep.queued_count = 0
      AND rep.scheduled_until = f.scheduled_until
    FROM sched_ctx s
    CROSS JOIN sched_first f
    CROSS JOIN sched_repeat rep
    JOIN public.org_stats_refresh_state state ON state.org_id = s.small_org
  ),
  'request_org_chart_refresh returns, persists, and preserves global scheduled_until for a small org behind a large org'
);

-- Test 32: an 8-minute cron job retained ahead of a 10-minute global cursor
-- keeps its earlier vt, stamps org_stats_refresh_state and returns active
-- requested_at/scheduled_until without consuming the global manual cursor,
-- and preserves both values on repeat calls.
DELETE FROM pgmq.q_cron_stat_app;
CREATE TEMP TABLE retained_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000140'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.retained140.app01'::text AS app_id,
  pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp() + INTERVAL '10 seconds') + INTERVAL '10 minutes' AS cursor_target;

UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = (SELECT cursor_target FROM retained_ctx),
    slot_used = 0
WHERE id = true;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Retained Cron Org 140', 'retained140@example.com'
FROM retained_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT org_id, app_id, '', 'Retained App 1', user_id
FROM retained_ctx;

SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object('appId', app_id, 'orgId', org_id, 'todayOnly', false)
  ),
  480
)
FROM retained_ctx;

CREATE TEMP TABLE retained_cron_before AS
SELECT q.vt
FROM pgmq.q_cron_stat_app q
JOIN retained_ctx r ON q.message->'payload'->>'appId' = r.app_id;

CREATE TEMP TABLE retained_first AS
SELECT res.requested_at, res.scheduled_until, res.queued_count
FROM retained_ctx r
CROSS JOIN LATERAL public.request_org_chart_refresh(r.org_id) AS res;

CREATE TEMP TABLE retained_repeat AS
SELECT res.requested_at, res.scheduled_until, res.queued_count
FROM retained_ctx r
CROSS JOIN LATERAL public.request_org_chart_refresh(r.org_id) AS res;

SELECT ok(
  (
    SELECT
      f.queued_count = 1
      AND f.requested_at IS NOT NULL
      AND f.scheduled_until = pg_catalog.timezone('UTC', b.vt)
      AND q.vt = b.vt
      AND COALESCE((q.message->'payload'->>'retainedCronSlot')::boolean, false) = true
      AND state.manual_refresh_requested_at = f.requested_at
      AND state.manual_refresh_scheduled_until = f.scheduled_until
      AND cur.slot_minute = r.cursor_target
      AND cur.slot_used = 0
      AND rep.queued_count = 0
      AND rep.requested_at = f.requested_at
      AND rep.scheduled_until = f.scheduled_until
    FROM retained_ctx r
    CROSS JOIN retained_cron_before b
    CROSS JOIN retained_first f
    CROSS JOIN retained_repeat rep
    JOIN pgmq.q_cron_stat_app q ON q.message->'payload'->>'appId' = r.app_id
    JOIN public.org_stats_refresh_state state ON state.org_id = r.org_id
    JOIN private.manual_stat_app_refresh_cursor cur ON cur.id = true
  ),
  'request_org_chart_refresh tracks retained earlier cron jobs without delaying them or consuming manual cursor slots'
);

-- Test 33: already-due non-manual cron jobs for stale apps without prior
-- refresh stamps still report active requested_at/queued_count without
-- duplicating queue messages or advancing the global manual cursor.
DELETE FROM pgmq.q_cron_stat_app;
CREATE TEMP TABLE due_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000141'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.due141'::text AS prefix,
  pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp() + INTERVAL '10 seconds') + INTERVAL '10 minutes' AS cursor_target;

UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = (SELECT cursor_target FROM due_ctx),
    slot_used = 0
WHERE id = true;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Due Cron Org 141', 'due141@example.com'
FROM due_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT d.org_id, d.prefix || '.app' || gs::text, '', 'Due App ' || gs::text, d.user_id
FROM due_ctx d
CROSS JOIN pg_catalog.generate_series(1, 2) AS gs;

SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object('appId', d.prefix || '.app' || gs::text, 'orgId', d.org_id, 'todayOnly', false)
  ),
  0
)
FROM due_ctx d
CROSS JOIN pg_catalog.generate_series(1, 2) AS gs;

CREATE TEMP TABLE due_first AS
SELECT res.requested_at, res.queued_count
FROM due_ctx d
CROSS JOIN LATERAL public.request_org_chart_refresh(d.org_id) AS res;

CREATE TEMP TABLE due_repeat AS
SELECT res.requested_at, res.queued_count
FROM due_ctx d
CROSS JOIN LATERAL public.request_org_chart_refresh(d.org_id) AS res;

SELECT ok(
  (
    SELECT
      f.queued_count = 2
      AND f.requested_at IS NOT NULL
      AND (SELECT pg_catalog.count(*)::int FROM pgmq.q_cron_stat_app q WHERE q.message->'payload'->>'orgId' = d.org_id::text) = 2
      AND cur.slot_minute = d.cursor_target
      AND cur.slot_used = 0
      AND rep.queued_count = 0
      AND rep.requested_at = f.requested_at
    FROM due_ctx d
    CROSS JOIN due_first f
    CROSS JOIN due_repeat rep
    JOIN private.manual_stat_app_refresh_cursor cur ON cur.id = true
  ),
  'request_org_chart_refresh tracks already-due non-manual cron jobs without duplicating messages or moving the manual cursor'
);

-- Test 34: an overdue manualOrgRefresh job with 40-minute-old refresh stamps
-- returns queued_count = 1 and a fresh requested_at without duplicating queue
-- messages or advancing the global manual cursor.
DELETE FROM pgmq.q_cron_stat_app;
CREATE TEMP TABLE overdue_manual_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000142'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.overdue142.app01'::text AS app_id,
  pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '40 minutes' AS old_stamp,
  pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp() + INTERVAL '10 seconds') + INTERVAL '10 minutes' AS cursor_target;

UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = (SELECT cursor_target FROM overdue_manual_ctx),
    slot_used = 0
WHERE id = true;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Overdue Manual Org 142', 'overdue142@example.com'
FROM overdue_manual_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT org_id, app_id, '', 'Overdue Manual App 1', user_id
FROM overdue_manual_ctx;

UPDATE public.org_stats_refresh_state os
SET manual_refresh_requested_at = o.old_stamp
FROM overdue_manual_ctx o
WHERE os.org_id = o.org_id;

INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
SELECT app_id, org_id, old_stamp
FROM overdue_manual_ctx
ON CONFLICT (app_id) DO UPDATE
SET owner_org = EXCLUDED.owner_org,
    stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at;

SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object(
      'appId', app_id,
      'orgId', org_id,
      'todayOnly', false,
      'manualOrgRefresh', true
    )
  ),
  0
)
FROM overdue_manual_ctx;

CREATE TEMP TABLE overdue_manual_result AS
SELECT res.requested_at, res.queued_count
FROM overdue_manual_ctx o
CROSS JOIN LATERAL public.request_org_chart_refresh(o.org_id) AS res;

SELECT ok(
  (
    SELECT
      r.queued_count = 1
      AND r.requested_at > o.old_stamp + INTERVAL '35 minutes'
      AND (SELECT pg_catalog.count(*)::int FROM pgmq.q_cron_stat_app q WHERE q.message->'payload'->>'orgId' = o.org_id::text) = 1
      AND cur.slot_minute = o.cursor_target
      AND cur.slot_used = 0
    FROM overdue_manual_ctx o
    CROSS JOIN overdue_manual_result r
    JOIN private.manual_stat_app_refresh_cursor cur ON cur.id = true
  ),
  'request_org_chart_refresh tracks overdue manual jobs without duplicating messages or moving the manual cursor'
);

-- Test 35: during an active manual generation that waited 20 minutes behind
-- other orgs, visiting when slot 0 becomes due must not advance
-- manual_refresh_requested_at or shrink the generation window.
DELETE FROM pgmq.q_cron_stat_app;
UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = pg_catalog.to_timestamp(0),
    slot_used = 0
WHERE id = true;

CREATE TEMP TABLE active_gen_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000143'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.active143'::text AS prefix,
  pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '20 minutes' AS old_req,
  pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) + INTERVAL '7 minutes' AS sched_until;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Active Gen Org 143', 'active143@example.com'
FROM active_gen_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT c.org_id, c.prefix || '.app' || pg_catalog.lpad(gs::text, 2, '0'), '', 'Active App ' || gs::text, c.user_id
FROM active_gen_ctx c
CROSS JOIN pg_catalog.generate_series(1, 70) AS gs;

UPDATE public.org_stats_refresh_state os
SET manual_refresh_requested_at = c.old_req,
    manual_refresh_scheduled_until = c.sched_until
FROM active_gen_ctx c
WHERE os.org_id = c.org_id;

INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at, stats_updated_at)
SELECT
  c.prefix || '.app' || pg_catalog.lpad(gs::text, 2, '0'),
  c.org_id,
  c.old_req,
  CASE WHEN gs BETWEEN 11 AND 60 THEN pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '6 minutes' END
FROM active_gen_ctx c
CROSS JOIN pg_catalog.generate_series(1, 70) AS gs
ON CONFLICT (app_id) DO UPDATE
SET owner_org = EXCLUDED.owner_org,
    stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at,
    stats_updated_at = EXCLUDED.stats_updated_at;

SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object(
      'appId', c.prefix || '.app' || pg_catalog.lpad(gs::text, 2, '0'),
      'orgId', c.org_id,
      'todayOnly', false,
      'manualOrgRefresh', true,
      'manualGenerationStartedAt', pg_catalog.to_char(c.old_req, 'YYYY-MM-DD"T"HH24:MI:SS.US')
    )
  ),
  CASE WHEN gs <= 10 THEN 0 ELSE 420 END
)
FROM active_gen_ctx c
CROSS JOIN pg_catalog.generate_series(1, 70) AS gs
WHERE gs <= 10 OR gs >= 61;

CREATE TEMP TABLE active_gen_res AS
SELECT r.requested_at, r.queued_count
FROM active_gen_ctx c
CROSS JOIN LATERAL public.request_org_chart_refresh(c.org_id) AS r;

SELECT ok(
  (
    SELECT
      r.queued_count = 0
      AND r.requested_at = c.old_req
      AND os.manual_refresh_requested_at = c.old_req
    FROM active_gen_ctx c
    CROSS JOIN active_gen_res r
    JOIN public.org_stats_refresh_state os ON os.org_id = c.org_id
  ),
  'request_org_chart_refresh does not advance manual_refresh_requested_at for due manual jobs during an active generation'
);

-- Test 36: when a manual refresh is overdue (scheduled_until more than 5 min
-- in the past) but still inside the 11-min generation age window, visiting
-- re-tracks the unread due manual job so the dashboard resumes polling without
-- duplicating queue messages or advancing the global manual cursor.
DELETE FROM pgmq.q_cron_stat_app;
CREATE TEMP TABLE overdue_ttl_ctx AS
SELECT
  '00000000-0000-4000-8000-000000000144'::uuid AS org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
  'com.test.overduettl144.app01'::text AS app_id,
  pg_catalog.timezone('UTC', pg_catalog.clock_timestamp()) - INTERVAL '6 minutes' AS old_req,
  pg_catalog.date_trunc('minute', pg_catalog.clock_timestamp() + INTERVAL '10 seconds') + INTERVAL '10 minutes' AS cursor_target;

UPDATE private.manual_stat_app_refresh_cursor
SET slot_minute = (SELECT cursor_target FROM overdue_ttl_ctx),
    slot_used = 0
WHERE id = true;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, user_id, 'Overdue TTL Org 144', 'overduettl144@example.com'
FROM overdue_ttl_ctx;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT org_id, app_id, '', 'Overdue TTL App 1', user_id
FROM overdue_ttl_ctx;

UPDATE public.org_stats_refresh_state os
SET manual_refresh_requested_at = c.old_req,
    manual_refresh_scheduled_until = c.old_req
FROM overdue_ttl_ctx c
WHERE os.org_id = c.org_id;

INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
SELECT app_id, org_id, old_req
FROM overdue_ttl_ctx
ON CONFLICT (app_id) DO UPDATE
SET owner_org = EXCLUDED.owner_org,
    stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at;

SELECT pgmq.send(
  'cron_stat_app',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_app',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object(
      'appId', app_id,
      'orgId', org_id,
      'todayOnly', false,
      'manualOrgRefresh', true,
      'manualGenerationStartedAt', pg_catalog.to_char(old_req, 'YYYY-MM-DD"T"HH24:MI:SS.US')
    )
  ),
  0
)
FROM overdue_ttl_ctx;

CREATE TEMP TABLE overdue_ttl_res AS
SELECT r.requested_at, r.queued_count
FROM overdue_ttl_ctx c
CROSS JOIN LATERAL public.request_org_chart_refresh(c.org_id) AS r;

SELECT ok(
  (
    SELECT
      r.queued_count = 1
      AND r.requested_at > c.old_req + INTERVAL '5 minutes'
      AND (SELECT pg_catalog.count(*)::int FROM pgmq.q_cron_stat_app q WHERE q.message->'payload'->>'orgId' = c.org_id::text) = 1
      AND cur.slot_minute = c.cursor_target
      AND cur.slot_used = 0
    FROM overdue_ttl_ctx c
    CROSS JOIN overdue_ttl_res r
    JOIN private.manual_stat_app_refresh_cursor cur ON cur.id = true
  ),
  'request_org_chart_refresh re-tracks overdue manual jobs once scheduled_until passes the 5-minute TTL'
);

SELECT * FROM finish();

ROLLBACK;
