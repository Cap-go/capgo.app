BEGIN;

SELECT plan(10);

SELECT ok(
  (
    SELECT c.relrowsecurity
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'cron_scheduler_state'
  ),
  'cron_scheduler_state has RLS enabled'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'cron_scheduler_state'
      AND NOT p.polpermissive
      AND p.polcmd = '*'
      AND pg_catalog.pg_get_expr(p.polqual, p.polrelid) = 'false'
      AND pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid) = 'false'
  ),
  'cron_scheduler_state has a restrictive deny-all policy'
);

SELECT ok(
  NOT pg_catalog.has_table_privilege('anon', 'public.cron_scheduler_state', 'SELECT,INSERT,UPDATE,DELETE')
  AND NOT pg_catalog.has_table_privilege('authenticated', 'public.cron_scheduler_state', 'SELECT,INSERT,UPDATE,DELETE'),
  'anon and authenticated have no table privileges on cron_scheduler_state'
);

SELECT ok(
  (
    SELECT p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc p
    WHERE p.oid = 'public.process_all_cron_tasks()'::pg_catalog.regprocedure
  ),
  'process_all_cron_tasks pins empty search_path'
);

SELECT ok(
  pg_catalog.pg_get_functiondef('public.process_all_cron_tasks()'::pg_catalog.regprocedure) LIKE '%cron_scheduler_state%',
  'process_all_cron_tasks tracks minute watermarks in cron_scheduler_state'
);

SELECT ok(
  pg_catalog.pg_get_functiondef('public.process_all_cron_tasks()'::pg_catalog.regprocedure) NOT LIKE '%EXTRACT(SECOND FROM NOW())%',
  'process_all_cron_tasks no longer gates minute/hourly tasks on EXTRACT(SECOND FROM NOW())'
);

-- pgmq.read orders by (vt ASC, msg_id ASC), breaking equal-vt ties by msg_id ASC.
SELECT pgmq.create('test_cron_vt_read_order');

SELECT pgmq.send_batch(
  'test_cron_vt_read_order',
  ARRAY[
    '{"function_name":"cron_stat_app","payload":{"appId":"staggered_lower_id"}}'::jsonb,
    '{"function_name":"cron_stat_app","payload":{"appId":"immediate_higher_id"}}'::jsonb,
    '{"function_name":"cron_stat_app","payload":{"appId":"tie_a"}}'::jsonb,
    '{"function_name":"cron_stat_app","payload":{"appId":"tie_b"}}'::jsonb
  ],
  0
);

UPDATE pgmq.q_test_cron_vt_read_order
SET vt = CASE message->'payload'->>'appId'
  WHEN 'immediate_higher_id' THEN pg_catalog.now() - INTERVAL '30 seconds'
  WHEN 'staggered_lower_id' THEN pg_catalog.now() - INTERVAL '10 seconds'
  ELSE pg_catalog.now() - INTERVAL '60 seconds'
END;

SELECT is(
  (SELECT message->'payload'->>'appId' FROM pgmq.read('test_cron_vt_read_order', 60, 1)),
  'tie_a',
  'pgmq.read returns first message in equal-vt tie by msg_id ASC'
);

SELECT is(
  (SELECT message->'payload'->>'appId' FROM pgmq.read('test_cron_vt_read_order', 60, 1)),
  'tie_b',
  'pgmq.read returns second message in equal-vt tie by msg_id ASC'
);

SELECT is(
  (SELECT message->'payload'->>'appId' FROM pgmq.read('test_cron_vt_read_order', 60, 1)),
  'immediate_higher_id',
  'pgmq.read returns earlier-vt message before lower-msg_id staggered message'
);

SELECT is(
  (SELECT message->'payload'->>'appId' FROM pgmq.read('test_cron_vt_read_order', 60, 1)),
  'staggered_lower_id',
  'pgmq.read then returns the remaining later-vt staggered message'
);

SELECT * FROM finish();

ROLLBACK;
