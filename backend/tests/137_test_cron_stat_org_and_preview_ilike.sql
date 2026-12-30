BEGIN;

SELECT plan(24);

-- Helper with empty search_path to capture EXPLAIN text for index-usage assertions.
CREATE FUNCTION pg_temp.explain_text(p_sql text)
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

-- 1. Function security metadata preserved.
SELECT ok(
  (
    SELECT p.prosecdef
      AND p.proconfig @> ARRAY['search_path=""']
      AND p.proowner = 'postgres'::pg_catalog.regrole
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'public.process_cron_stat_org_jobs(integer,uuid)'::pg_catalog.regprocedure
  ),
  'process_cron_stat_org_jobs remains SECURITY DEFINER owned by postgres with empty search_path'
);

-- 2. All expected indexes exist and are valid.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_org_stats_refresh_state_pending'
      AND i.indisvalid
  ),
  'idx_org_stats_refresh_state_pending exists and is valid'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_app_stats_refresh_state_completed_owner_org'
      AND i.indisvalid
  ),
  'idx_app_stats_refresh_state_completed_owner_org exists and is valid'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_app_stats_refresh_state_pending'
      AND i.indisvalid
  ),
  'idx_app_stats_refresh_state_pending exists and is valid'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'pgmq'
      AND c.relname = 'q_cron_stat_org_payload_org_id_idx'
      AND i.indisvalid
  ),
  'pgmq.q_cron_stat_org_payload_org_id_idx exists and is valid'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_apps_lower_app_id'
      AND i.indisvalid
  ),
  'idx_apps_lower_app_id exists and is valid'
);

-- Clear pre-existing queue/refresh state inside this rolled-back test transaction
-- so batch assertions only observe our test fixtures.
DELETE FROM pgmq.q_cron_stat_org;
UPDATE public.org_stats_refresh_state
SET stats_refresh_requested_at = NULL,
    stats_updated_at = pg_catalog.timezone('UTC', pg_catalog.now());
UPDATE public.app_stats_refresh_state
SET stats_refresh_requested_at = NULL,
    stats_updated_at = NULL;

-- Deterministic ordered UUIDs for exact ORDER BY / batch-cap verification.
CREATE TEMP TABLE test137_orgs (
  label text PRIMARY KEY,
  org_id uuid NOT NULL,
  customer_id text NOT NULL
);

INSERT INTO test137_orgs (label, org_id, customer_id)
VALUES
  ('direct_pending_1', '00000000-0000-4000-8000-000000001371'::uuid, 'cus_test137_1'),
  ('direct_pending_null_upd', '00000000-0000-4000-8000-000000001372'::uuid, 'cus_test137_2'),
  ('already_queued', '00000000-0000-4000-8000-000000001373'::uuid, 'cus_test137_3'),
  ('app_completed_ready', '00000000-0000-4000-8000-000000001374'::uuid, 'cus_test137_4'),
  ('app_completed_null_org_upd', '00000000-0000-4000-8000-000000001375'::uuid, 'cus_test137_5'),
  ('app_completed_with_pending', '00000000-0000-4000-8000-000000001376'::uuid, 'cus_test137_6'),
  ('idle_org', '00000000-0000-4000-8000-000000001377'::uuid, 'cus_test137_7'),
  ('single_target', '00000000-0000-4000-8000-000000001378'::uuid, 'cus_test137_8');

INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT
  o.customer_id,
  'succeeded'::public.stripe_status,
  'prod_LQIregjtNduh4q',
  pg_catalog.now() + INTERVAL '1 day'
FROM test137_orgs AS o;

INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
SELECT
  o.org_id,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid,
  'Test 137 ' || o.label,
  'test137@example.com',
  o.customer_id
FROM test137_orgs AS o;

CREATE FUNCTION pg_temp.org(p_label text)
RETURNS uuid
LANGUAGE sql
SET search_path = ''
AS $$
  SELECT org_id FROM pg_temp.test137_orgs WHERE label = p_label
$$;

-- Seed mixed-case app with underscore plus 250 filler apps for EXPLAIN index tests.
INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id, allow_preview)
VALUES
  (pg_temp.org('app_completed_ready'), 'Com.Test137.Ready_App', '', 'Ready App', '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, true),
  (pg_temp.org('app_completed_null_org_upd'), 'com.test137.nullorg.app', '', 'Null Org App', '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, false),
  (pg_temp.org('app_completed_with_pending'), 'com.test137.done.app', '', 'Done App', '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, false),
  (pg_temp.org('app_completed_with_pending'), 'com.test137.pending.app', '', 'Pending App', '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, false),
  (pg_temp.org('idle_org'), 'com.test137.idle.app', '', 'Idle App', '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, false);

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id, allow_preview)
SELECT
  pg_temp.org('idle_org'),
  'com.test137.filler.' || gs::text,
  '',
  'Filler ' || gs::text,
  '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid,
  false
FROM pg_catalog.generate_series(1, 250) AS gs;

ANALYZE public.apps;
ANALYZE public.org_stats_refresh_state;
ANALYZE public.app_stats_refresh_state;

-- 3. EXPLAIN index usage checks (disable seqscan to assert index matchability even on small test tables).
SET LOCAL enable_seqscan = off;

SELECT ok(
  pg_temp.explain_text(
    $q$
      SELECT app_id, allow_preview
      FROM public.apps
      WHERE pg_catalog.lower(app_id) = pg_catalog.lower('com.test137.ready_app')
      LIMIT 1
    $q$
  ) LIKE '%idx_apps_lower_app_id%',
  'case-insensitive preview lookup plans an index scan on idx_apps_lower_app_id'
);

SELECT ok(
  pg_temp.explain_text(
    $q$
      SELECT state.org_id
      FROM public.org_stats_refresh_state AS state
      WHERE state.stats_refresh_requested_at IS NOT NULL
        AND (state.stats_updated_at IS NULL OR state.stats_refresh_requested_at > state.stats_updated_at)
    $q$
  ) LIKE '%idx_org_stats_refresh_state_pending%',
  'pending org stats refresh predicate plans an index scan on idx_org_stats_refresh_state_pending'
);

SELECT ok(
  pg_temp.explain_text(
    $q$
      SELECT completed.owner_org, pg_catalog.max(completed.stats_updated_at)
      FROM public.app_stats_refresh_state AS completed
      WHERE completed.stats_updated_at IS NOT NULL
      GROUP BY completed.owner_org
    $q$
  ) LIKE '%idx_app_stats_refresh_state_completed_owner_org%',
  'completed app stats aggregation plans an index scan on idx_app_stats_refresh_state_completed_owner_org'
);

SELECT ok(
  pg_temp.explain_text(
    $q$
      SELECT 1
      FROM public.app_stats_refresh_state AS pending
      WHERE pending.owner_org = '00000000-0000-4000-8000-000000001376'::uuid
        AND pending.stats_refresh_requested_at IS NOT NULL
        AND (pending.stats_updated_at IS NULL OR pending.stats_updated_at < pending.stats_refresh_requested_at)
    $q$
  ) LIKE '%idx_app_stats_refresh_state_pending%',
  'pending app stats probe plans an index scan on idx_app_stats_refresh_state_pending'
);

RESET enable_seqscan;

-- 4. Preview lower(app_id) functional parity (case-insensitive equality, no LIKE wildcard matches).
SELECT is(
  (
    SELECT app_id::text || ':' || allow_preview::text
    FROM public.apps
    WHERE pg_catalog.lower(app_id) = pg_catalog.lower('com.test137.ready_app')
    LIMIT 1
  ),
  'Com.Test137.Ready_App:true',
  'lower(app_id) lookup resolves mixed-case app_id from lowercase preview hostname'
);

SELECT is(
  (
    SELECT pg_catalog.count(*)::integer
    FROM public.apps
    WHERE pg_catalog.lower(app_id) = pg_catalog.lower('com.test137.readyXapp')
  ),
  0,
  'lower(app_id) lookup does not treat underscore as a wildcard'
);

SELECT is(
  (
    SELECT pg_catalog.count(*)::integer
    FROM public.apps
    WHERE pg_catalog.lower(app_id) = pg_catalog.lower('com.test137.%')
  ),
  0,
  'lower(app_id) lookup does not treat percent as a wildcard'
);

-- 5. Configure org & app refresh states for full process_cron_stat_org_jobs() parity test.
CREATE TEMP TABLE test137_ts AS
SELECT
  '2026-12-30 10:00:00'::timestamp without time zone AS t_old,
  '2026-12-30 10:05:00'::timestamp without time zone AS t_mid,
  '2026-12-30 10:10:00'::timestamp without time zone AS t_new,
  '2026-12-30 10:12:00'::timestamp without time zone AS t_latest;

UPDATE public.org_stats_refresh_state
SET stats_updated_at = (SELECT t_old FROM test137_ts),
    stats_refresh_requested_at = (SELECT t_mid FROM test137_ts)
WHERE org_id IN (pg_temp.org('direct_pending_1'), pg_temp.org('already_queued'), pg_temp.org('single_target'));

UPDATE public.org_stats_refresh_state
SET stats_updated_at = NULL,
    stats_refresh_requested_at = (SELECT t_mid FROM test137_ts)
WHERE org_id = pg_temp.org('direct_pending_null_upd');

UPDATE public.org_stats_refresh_state
SET stats_updated_at = (SELECT t_old FROM test137_ts),
    stats_refresh_requested_at = (SELECT t_old FROM test137_ts)
WHERE org_id IN (pg_temp.org('app_completed_ready'), pg_temp.org('app_completed_with_pending'), pg_temp.org('idle_org'));

UPDATE public.org_stats_refresh_state
SET stats_updated_at = NULL,
    stats_refresh_requested_at = NULL
WHERE org_id = pg_temp.org('app_completed_null_org_upd');

-- Pre-enqueue already_queued so producer must skip it.
SELECT pgmq.send(
  'cron_stat_org',
  pg_catalog.jsonb_build_object(
    'function_name', 'cron_stat_org',
    'function_type', 'cloudflare',
    'payload', pg_catalog.jsonb_build_object('orgId', pg_temp.org('already_queued'))
  )
);

-- Configure app states:
-- * app_completed_ready: completed newer than org watermark (t_new > t_old)
-- * app_completed_null_org_upd: completed when org watermark is NULL
-- * app_completed_with_pending: one app completed at t_new, another still pending (requested at t_new, updated NULL)
-- * idle_org: completed at t_old (= org watermark, not newer)
UPDATE public.app_stats_refresh_state
SET stats_refresh_requested_at = (SELECT t_mid FROM test137_ts),
    stats_updated_at = (SELECT t_new FROM test137_ts)
WHERE app_id IN ('Com.Test137.Ready_App', 'com.test137.nullorg.app', 'com.test137.done.app');

UPDATE public.app_stats_refresh_state
SET stats_refresh_requested_at = (SELECT t_new FROM test137_ts),
    stats_updated_at = NULL
WHERE app_id = 'com.test137.pending.app';

UPDATE public.app_stats_refresh_state
SET stats_refresh_requested_at = (SELECT t_old FROM test137_ts),
    stats_updated_at = (SELECT t_old FROM test137_ts)
WHERE app_id = 'com.test137.idle.app';

-- 5a. Single-org call queues ONLY single_target and leaves the batch candidates untouched.
SELECT is(
  public.process_cron_stat_org_jobs(500, pg_temp.org('single_target')),
  1,
  'process_cron_stat_org_jobs(500, p_org_id) queues the targeted pending org'
);

SELECT is(
  (
    SELECT pg_catalog.count(*)::integer
    FROM pgmq.q_cron_stat_org
    WHERE message->'payload'->>'orgId' = pg_temp.org('single_target')::text
  ),
  1,
  'single-org call enqueued exactly one message for single_target'
);

SELECT is(
  public.process_cron_stat_org_jobs(500, pg_temp.org('single_target')),
  0,
  'repeat single-org call skips already-queued org'
);

-- 5b. Batch call with p_batch_size = 1 obeys ORDER BY state.org_id (direct_pending_1 comes first).
SELECT is(
  public.process_cron_stat_org_jobs(1, NULL),
  1,
  'process_cron_stat_org_jobs(1, NULL) respects batch size cap of 1'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pgmq.q_cron_stat_org
    WHERE message->'payload'->>'orgId' = pg_temp.org('direct_pending_1')::text
  )
  AND NOT EXISTS (
    SELECT 1
    FROM pgmq.q_cron_stat_org
    WHERE message->'payload'->>'orgId' = pg_temp.org('direct_pending_null_upd')::text
  ),
  'batch cap queues lowest org_id first (ORDER BY state.org_id)'
);

-- 5c. Remaining batch call queues direct_pending_null_upd, app_completed_ready, and app_completed_null_org_upd (3 total),
-- while skipping already_queued, app_completed_with_pending, and idle_org.
SELECT is(
  public.process_cron_stat_org_jobs(500, NULL),
  3,
  'process_cron_stat_org_jobs(500, NULL) queues all 3 remaining ready orgs and skips blocked/queued/idle orgs'
);

SELECT is(
  (
    SELECT pg_catalog.array_agg((message->'payload'->>'orgId')::uuid ORDER BY (message->'payload'->>'orgId')::uuid)
    FROM pgmq.q_cron_stat_org
  ),
  ARRAY[
    pg_temp.org('direct_pending_1'),
    pg_temp.org('direct_pending_null_upd'),
    pg_temp.org('already_queued'),
    pg_temp.org('app_completed_ready'),
    pg_temp.org('app_completed_null_org_upd'),
    pg_temp.org('single_target')
  ],
  'exact expected set of orgs is queued with zero duplicates and zero idle/blocked orgs'
);

SELECT is(
  (
    SELECT stats_refresh_requested_at
    FROM public.org_stats_refresh_state
    WHERE org_id = pg_temp.org('app_completed_ready')
  ),
  (SELECT t_new FROM test137_ts),
  'app-completed branch stamps org_stats_refresh_state.stats_refresh_requested_at with max app stats_updated_at'
);

SELECT is(
  public.process_cron_stat_org_jobs(500, NULL),
  0,
  'repeat batch call is a no-op once all ready orgs are queued'
);

-- 5d. Once the pending app finishes on app_completed_with_pending, the org becomes eligible and gets queued.
UPDATE public.app_stats_refresh_state
SET stats_updated_at = (SELECT t_latest FROM test137_ts)
WHERE app_id = 'com.test137.pending.app';

SELECT is(
  public.process_cron_stat_org_jobs(500, NULL),
  1,
  'completing the last pending app unblocks and queues app_completed_with_pending'
);

SELECT is(
  (
    SELECT stats_refresh_requested_at
    FROM public.org_stats_refresh_state
    WHERE org_id = pg_temp.org('app_completed_with_pending')
  ),
  (SELECT t_latest FROM test137_ts),
  'unblocked org stamps stats_refresh_requested_at with latest completed app timestamp'
);

SELECT * FROM finish();
ROLLBACK;
