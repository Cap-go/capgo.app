-- 20270101070000_pgmq_cleanup_and_bounded_waker: verify cleanup_queue_messages,
-- partial stuck-message indexes, bounded process_function_queue counts, and
-- O(1) wake_cron_bandwidth_zone_queue probes.
BEGIN;

SELECT plan(31);

-- Helper: capture the EXPLAIN text plan for a query (empty search_path required).
CREATE FUNCTION pg_temp.explain_plan(p_sql text) RETURNS text
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_line text;
  v_plan text := '';
BEGIN
  FOR v_line IN EXECUTE 'EXPLAIN ' || p_sql LOOP
    v_plan := v_plan || v_line || E'\n';
  END LOOP;
  RETURN v_plan;
END;
$$;

-- Helper: delta of queued http_dispatch_outbox calls for a target after invoking a waker.
CREATE FUNCTION pg_temp.measure_waker_calls(p_target text, p_sql text) RETURNS bigint
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_before bigint;
  v_after bigint;
BEGIN
  SELECT COALESCE(pg_catalog.sum(calls), 0)::bigint
  INTO v_before
  FROM public.http_dispatch_outbox
  WHERE target = p_target;

  EXECUTE p_sql;

  SELECT COALESCE(pg_catalog.sum(calls), 0)::bigint
  INTO v_after
  FROM public.http_dispatch_outbox
  WHERE target = p_target;

  RETURN v_after - v_before;
END;
$$;

-- 1. Security attributes, search_path, and ACL preservation.
SELECT ok(
  (
    SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'public.cleanup_queue_messages(integer,integer,integer)'::pg_catalog.regprocedure
  ),
  'cleanup_queue_messages stays SECURITY DEFINER with empty search_path'
);

SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.cleanup_queue_messages(integer,integer,integer)', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.cleanup_queue_messages(integer,integer,integer)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.cleanup_queue_messages(integer,integer,integer)', 'EXECUTE'),
  'cleanup_queue_messages preserves service_role-only EXECUTE ACL'
);

SELECT ok(
  (
    SELECT (NOT p.prosecdef) AND p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'public.process_function_queue(text,integer)'::pg_catalog.regprocedure
  ),
  'process_function_queue stays SECURITY INVOKER with empty search_path'
);

SELECT ok(
  (
    SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'public.wake_cron_bandwidth_zone_queue()'::pg_catalog.regprocedure
  ),
  'wake_cron_bandwidth_zone_queue stays SECURITY DEFINER with empty search_path'
);

SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.wake_cron_bandwidth_zone_queue()', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.wake_cron_bandwidth_zone_queue()', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.wake_cron_bandwidth_zone_queue()', 'EXECUTE'),
  'wake_cron_bandwidth_zone_queue preserves service_role-only EXECUTE ACL'
);

SELECT ok(
  (
    SELECT p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'pgmq.create_non_partitioned(text)'::pg_catalog.regprocedure
  ),
  'pgmq.create_non_partitioned sets empty search_path'
);

-- 2. Newly created queues get the partial stuck-message index. Existing queues
-- are indexed only out-of-band (CREATE INDEX CONCURRENTLY ops script), never
-- inline in the migration; section 3c covers cleanup on an unindexed queue.
SELECT pgmq.create('test_r4_7_cleanup');
SELECT pgmq.create('test_r4_7_empty');
-- 47-character queue name (max pgmq length): table name is 49 chars, index name truncates to 63 bytes.
SELECT pgmq.create('test_r4_7_long_queue_name_47_chars_0123456789ab');

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    INNER JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
    INNER JOIN pg_catalog.pg_namespace AS idx_ns ON idx_ns.oid = idx.relnamespace
    WHERE idx_ns.nspname = 'pgmq'
      AND idx.relname = 'q_test_r4_7_cleanup_stuck_read_ct_idx'
      AND i.indisvalid
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(read_ct > 5)'
  ),
  'pgmq.create automatically builds the partial (read_ct > 5) index on new queues'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    INNER JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
    INNER JOIN pg_catalog.pg_namespace AS idx_ns ON idx_ns.oid = idx.relnamespace
    INNER JOIN pg_catalog.pg_class AS t ON t.oid = i.indrelid
    INNER JOIN pg_catalog.pg_namespace AS tn ON tn.oid = t.relnamespace
    WHERE idx_ns.nspname = 'pgmq'
      AND tn.nspname = 'pgmq'
      AND t.relname = 'q_test_r4_7_long_queue_name_47_chars_0123456789ab'
      AND idx.relname = (t.relname || '_stuck_read_ct_idx')::pg_catalog.name
      AND pg_catalog.octet_length(idx.relname::text) = 63
      AND i.indisvalid
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(read_ct > 5)'
  ),
  'pgmq.create builds a 63-byte truncated partial index matching base-table lookup for 47-char queue names'
);

-- 3. Populate test_r4_7_cleanup with healthy rows, boundary read_ct = 5 rows,
-- poison read_ct > 5 rows, plus fresh and expired archive rows; verify EXPLAIN
-- uses the partial index and cleanup_queue_messages deletes only poison & expired rows.
INSERT INTO pgmq.q_test_r4_7_cleanup (read_ct, vt, message)
SELECT
  CASE
    WHEN g <= 2500 THEN 0
    WHEN g <= 2504 THEN 5
    ELSE 6
  END,
  pg_catalog.now(),
  pg_catalog.jsonb_build_object('seq', g)
FROM pg_catalog.generate_series(1, 2514) AS g;

INSERT INTO pgmq.a_test_r4_7_cleanup (msg_id, read_ct, archived_at, vt, message)
SELECT
  g,
  1,
  CASE
    WHEN g <= 25 THEN pg_catalog.now() - INTERVAL '3 days'
    ELSE pg_catalog.now() - INTERVAL '1 hour'
  END,
  pg_catalog.now(),
  pg_catalog.jsonb_build_object('archived_seq', g)
FROM pg_catalog.generate_series(1, 30) AS g;

ANALYZE pgmq.q_test_r4_7_cleanup;

SELECT ok(
  pg_temp.explain_plan(
    'DELETE FROM pgmq.q_test_r4_7_cleanup WHERE ctid IN (SELECT ctid FROM pgmq.q_test_r4_7_cleanup WHERE read_ct > 5 LIMIT 5000)'
  ) LIKE '%q_test_r4_7_cleanup_stuck_read_ct_idx%',
  'EXPLAIN uses q_test_r4_7_cleanup_stuck_read_ct_idx for read_ct > 5 cleanup'
);

-- Use small batch_size = 4 so multiple outer passes run across both archive and stuck rows,
-- exercising active-set skipping on empty queues (test_r4_7_empty) while draining all rows.
SELECT public.cleanup_queue_messages(1000, 4, 60000);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_cleanup WHERE read_ct > 5),
  0,
  'cleanup_queue_messages deletes all poison rows with read_ct > 5 across multiple batches'
);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_cleanup WHERE read_ct = 5),
  4,
  'cleanup_queue_messages preserves boundary rows with read_ct = 5'
);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_cleanup WHERE read_ct <= 5),
  2504,
  'cleanup_queue_messages preserves all healthy rows with read_ct <= 5'
);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.a_test_r4_7_cleanup WHERE archived_at < pg_catalog.now() - INTERVAL '2 days'),
  0,
  'cleanup_queue_messages deletes all expired archive rows across multiple batches'
);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.a_test_r4_7_cleanup),
  5,
  'cleanup_queue_messages preserves recent (<2 days) archive rows'
);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_empty),
  0,
  'cleanup_queue_messages handles empty queues cleanly'
);

-- 3c. Pre-existing queue without the partial index (migration never builds it
-- inline): cleanup must still delete poison rows via the seq-scan fallback.
SELECT pgmq.create('test_r4_7_noidx');
DROP INDEX pgmq.q_test_r4_7_noidx_stuck_read_ct_idx;

INSERT INTO pgmq.q_test_r4_7_noidx (read_ct, vt, message)
SELECT
  CASE WHEN g <= 50 THEN 0 ELSE 9 END,
  pg_catalog.now(),
  pg_catalog.jsonb_build_object('seq', g)
FROM pg_catalog.generate_series(1, 63) AS g;

SELECT public.cleanup_queue_messages(1000, 4, 60000);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_noidx WHERE read_ct > 5),
  0,
  'cleanup_queue_messages deletes poison rows on a queue without the partial index'
);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_noidx WHERE read_ct <= 5),
  50,
  'cleanup_queue_messages preserves healthy rows on a queue without the partial index'
);

-- 3b. Short batch (ROW_COUNT < batch_size due to concurrent row change/skip) must not
-- prematurely mark a queue done before all remaining rows are drained.
SELECT pgmq.create('test_r4_7_short_batch');

CREATE FUNCTION pg_temp.skip_first_delete_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF pg_catalog.current_setting('app.test_r4_7_skip_once', true) = '1' THEN
    PERFORM pg_catalog.set_config('app.test_r4_7_skip_once', '0', true);
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER trg_skip_first_stuck_delete
  BEFORE DELETE ON pgmq.q_test_r4_7_short_batch
  FOR EACH ROW
  EXECUTE FUNCTION pg_temp.skip_first_delete_once();

CREATE TRIGGER trg_skip_first_archive_delete
  BEFORE DELETE ON pgmq.a_test_r4_7_short_batch
  FOR EACH ROW
  EXECUTE FUNCTION pg_temp.skip_first_delete_once();

INSERT INTO pgmq.q_test_r4_7_short_batch (read_ct, vt, message)
SELECT 6, pg_catalog.now(), pg_catalog.jsonb_build_object('seq', g)
FROM pg_catalog.generate_series(1, 6) AS g;

INSERT INTO pgmq.a_test_r4_7_short_batch (msg_id, read_ct, archived_at, vt, message)
SELECT g, 1, pg_catalog.now() - INTERVAL '3 days', pg_catalog.now(), pg_catalog.jsonb_build_object('seq', g)
FROM pg_catalog.generate_series(1, 6) AS g;

-- First delete on archive gets ROW_COUNT = 3 < batch_size = 4; must keep draining.
SELECT pg_catalog.set_config('app.test_r4_7_skip_once', '1', true);
SELECT public.cleanup_queue_messages(100, 4, 60000);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.a_test_r4_7_short_batch),
  0,
  'cleanup_queue_messages keeps draining expired archive rows after a short batch'
);

-- Re-populate stuck rows and trigger short batch on the stuck table too.
INSERT INTO pgmq.q_test_r4_7_short_batch (read_ct, vt, message)
SELECT 6, pg_catalog.now(), pg_catalog.jsonb_build_object('seq', g)
FROM pg_catalog.generate_series(1, 6) AS g;

SELECT pg_catalog.set_config('app.test_r4_7_skip_once', '1', true);
SELECT public.cleanup_queue_messages(100, 4, 60000);

SELECT is(
  (SELECT pg_catalog.count(*)::int FROM pgmq.q_test_r4_7_short_batch WHERE read_ct > 5),
  0,
  'cleanup_queue_messages keeps draining stuck rows after a short batch'
);

-- 4. process_function_queue parity across 0, partial, exact multiple, >10x batch,
-- onboarding_queue (cap batch_size to 4 & awaited), and invisible future vt rows.
SELECT pgmq.create('test_r4_7_waker');

-- 0 ready rows (only invisible future-vt row) -> 0 calls
INSERT INTO pgmq.q_test_r4_7_waker (vt, message)
VALUES (pg_catalog.now() + INTERVAL '1 hour', '{"n":0}'::jsonb);

SELECT is(
  pg_temp.measure_waker_calls('test_r4_7_waker', $$SELECT public.process_function_queue('test_r4_7_waker', 5)$$),
  0::bigint,
  'process_function_queue dispatches 0 calls when 0 rows are visible'
);

-- Partial batch: 3 visible rows, batch_size 5 -> ceil(3/5) = 1 call
INSERT INTO pgmq.q_test_r4_7_waker (vt, message)
SELECT pg_catalog.now() - INTERVAL '1 second', pg_catalog.jsonb_build_object('n', g)
FROM pg_catalog.generate_series(1, 3) AS g;

SELECT is(
  pg_temp.measure_waker_calls('test_r4_7_waker', $$SELECT public.process_function_queue('test_r4_7_waker', 5)$$),
  1::bigint,
  'process_function_queue dispatches 1 call for partial batch (3 rows, batch_size 5)'
);

-- Exact multiple: 15 visible rows (add 12), batch_size 5 -> ceil(15/5) = 3 calls
INSERT INTO pgmq.q_test_r4_7_waker (vt, message)
SELECT pg_catalog.now() - INTERVAL '1 second', pg_catalog.jsonb_build_object('n', g)
FROM pg_catalog.generate_series(4, 15) AS g;

SELECT is(
  pg_temp.measure_waker_calls('test_r4_7_waker', $$SELECT public.process_function_queue('test_r4_7_waker', 5)$$),
  3::bigint,
  'process_function_queue dispatches 3 calls for exact multiple (15 rows, batch_size 5)'
);

-- Exact 10x boundary: 50 visible rows (add 35), batch_size 5 -> ceil(50/5) = 10 calls
INSERT INTO pgmq.q_test_r4_7_waker (vt, message)
SELECT pg_catalog.now() - INTERVAL '1 second', pg_catalog.jsonb_build_object('n', g)
FROM pg_catalog.generate_series(16, 50) AS g;

SELECT is(
  pg_temp.measure_waker_calls('test_r4_7_waker', $$SELECT public.process_function_queue('test_r4_7_waker', 5)$$),
  10::bigint,
  'process_function_queue dispatches 10 calls at exact 10x batch boundary (50 rows, batch_size 5)'
);

-- Just below 10x boundary: 46 visible rows with batch_size 5 -> ceil(46/5) = 10;
-- check 45 rows with batch_size 5 -> 9 calls (verifies limit doesn't over-count)
DELETE FROM pgmq.q_test_r4_7_waker
WHERE msg_id IN (
  SELECT msg_id FROM pgmq.q_test_r4_7_waker WHERE vt <= pg_catalog.now() ORDER BY msg_id DESC LIMIT 5
);

SELECT is(
  pg_temp.measure_waker_calls('test_r4_7_waker', $$SELECT public.process_function_queue('test_r4_7_waker', 5)$$),
  9::bigint,
  'process_function_queue dispatches 9 calls for 9x batch (45 rows, batch_size 5)'
);

-- >10x backlog: 200 visible rows (add 155), batch_size 5 -> capped at 10 calls
INSERT INTO pgmq.q_test_r4_7_waker (vt, message)
SELECT pg_catalog.now() - INTERVAL '1 second', pg_catalog.jsonb_build_object('n', g)
FROM pg_catalog.generate_series(51, 205) AS g;

SELECT is(
  pg_temp.measure_waker_calls('test_r4_7_waker', $$SELECT public.process_function_queue('test_r4_7_waker', 5)$$),
  10::bigint,
  'process_function_queue caps at 10 calls when visible backlog exceeds 10x batch (200 rows, batch_size 5)'
);

-- onboarding_queue (cron_onboarding_refresh_apps): awaited_queue = true -> 1 call, batch_size capped at 4
SELECT pgmq.purge_queue('cron_onboarding_refresh_apps');

SELECT is(
  pg_temp.measure_waker_calls(
    'cron_onboarding_refresh_apps',
    $$SELECT public.process_function_queue('cron_onboarding_refresh_apps', 50)$$
  ),
  0::bigint,
  'process_function_queue dispatches 0 calls for empty onboarding_queue'
);

INSERT INTO pgmq.q_cron_onboarding_refresh_apps (vt, message)
SELECT pg_catalog.now() - INTERVAL '1 second', pg_catalog.jsonb_build_object('n', g)
FROM pg_catalog.generate_series(1, 25) AS g;

SELECT is(
  pg_temp.measure_waker_calls(
    'cron_onboarding_refresh_apps',
    $$SELECT public.process_function_queue('cron_onboarding_refresh_apps', 50)$$
  ),
  1::bigint,
  'process_function_queue dispatches exactly 1 awaited call for onboarding_queue backlog'
);

SELECT is(
  (
    SELECT (body->>'batch_size')::int
    FROM public.http_dispatch_outbox
    WHERE target = 'cron_onboarding_refresh_apps'
    ORDER BY id DESC
    LIMIT 1
  ),
  4,
  'process_function_queue preserves onboarding_queue batch_size cap of 4'
);

SELECT is(
  (
    SELECT (body->>'wait_for_completion')::boolean
    FROM public.http_dispatch_outbox
    WHERE target = 'cron_onboarding_refresh_apps'
    ORDER BY id DESC
    LIMIT 1
  ),
  true,
  'process_function_queue preserves wait_for_completion = true for onboarding_queue'
);

-- 5. wake_cron_bandwidth_zone_queue: 0 on empty/invisible, 1 on >=1 ready rows.
SELECT pgmq.purge_queue('cron_bandwidth_zone');

INSERT INTO pgmq.q_cron_bandwidth_zone (vt, message)
VALUES (pg_catalog.now() + INTERVAL '1 hour', '{"n":0}'::jsonb);

SELECT is(
  pg_temp.measure_waker_calls('cron_bandwidth_zone', $$SELECT public.wake_cron_bandwidth_zone_queue()$$),
  0::bigint,
  'wake_cron_bandwidth_zone_queue no-ops when 0 rows are visible'
);

INSERT INTO pgmq.q_cron_bandwidth_zone (vt, message)
SELECT pg_catalog.now() - INTERVAL '1 second', pg_catalog.jsonb_build_object('n', g)
FROM pg_catalog.generate_series(1, 20) AS g;

SELECT is(
  pg_temp.measure_waker_calls('cron_bandwidth_zone', $$SELECT public.wake_cron_bandwidth_zone_queue()$$),
  1::bigint,
  'wake_cron_bandwidth_zone_queue dispatches exactly 1 call when >=1 rows are visible'
);

SELECT * FROM finish();

ROLLBACK;
