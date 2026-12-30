-- Verify composite and partial indexes on public.channel_devices exist, are valid,
-- and are chosen by the planner without regressing exact-match lookups, and verify
-- get_latest_cli_bundle uses existing idx_app_versions_app_deleted_created_at on both
-- UNION ALL branches without adding a competing index on public.app_versions.
BEGIN;

SELECT plan(13);

-- 1. Both channel_devices indexes exist and are valid on fresh/small databases.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_channel_devices_app_updated_at_cover'
      AND i.indrelid = 'public.channel_devices'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(app_id, updated_at DESC) INCLUDE (device_id, channel_id)%'
  ),
  'idx_channel_devices_app_updated_at_cover exists, is valid, and covers (app_id, updated_at DESC) INCLUDE (device_id, channel_id)'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_channel_devices_self_set_expiry'
      AND i.indrelid = 'public.channel_devices'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(is_self_set = true)'
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(updated_at) WHERE (is_self_set = true)%'
  ),
  'idx_channel_devices_self_set_expiry exists, is valid, and indexes (updated_at) WHERE (is_self_set = true)'
);

-- No competing (app_id, created_at DESC) index on app_versions; existing composite index stays intact.
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class AS c
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_app_versions_app_created_at_desc'
  ),
  'idx_app_versions_app_created_at_desc is not created on public.app_versions'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_app_versions_app_deleted_created_at'
      AND i.indrelid = 'public.app_versions'::regclass
      AND i.indisvalid
      AND pg_catalog.pg_get_indexdef(i.indexrelid) LIKE '%(app_id, deleted, created_at DESC)%'
  ),
  'existing idx_app_versions_app_deleted_created_at is valid and indexes (app_id, deleted, created_at DESC)'
);

-- Keep the EXPLAIN check synced with cleanup_old_channel_devices().
SELECT ok(
  (SELECT pg_catalog.strpos(p.prosrc, 'WHERE is_self_set') > 0
      AND pg_catalog.strpos(p.prosrc, 'AND updated_at < NOW() - INTERVAL ''90 days''') > 0
   FROM pg_catalog.pg_proc AS p
   WHERE p.oid = 'public.cleanup_old_channel_devices()'::regprocedure),
  'cleanup_old_channel_devices() filters on is_self_set and updated_at < NOW() - INTERVAL ''90 days'''
);

-- 2. Seed enough rows across multiple apps (including 90% self-set rows) so the planner
-- evaluates index plans realistically.
SET LOCAL session_replication_role = replica;

WITH fx AS (
  SELECT
    gen_random_uuid() AS org_id,
    'cus_pgtap_135_' || substr(gen_random_uuid()::text, 1, 8) AS cust_id
),
ins_si AS (
  INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
  SELECT cust_id, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM fx
),
ins_org AS (
  INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
  SELECT org_id, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-135-org', 'pgtap-135@example.com', cust_id FROM fx
  RETURNING id
),
ins_apps AS (
  INSERT INTO public.apps (app_id, owner_org, name, icon_url)
  SELECT 'com.pgtap.135.app' || g, ins_org.id, 'PGTAP 135 ' || g, ''
  FROM ins_org, pg_catalog.generate_series(1, 20) AS g
  RETURNING app_id, owner_org
),
ins_channels AS (
  INSERT INTO public.channels (app_id, owner_org, created_by, name, public, ios, android, electron)
  SELECT a.app_id, a.owner_org, '6aa76066-55ef-4238-ade6-0b32334a4097', 'prod', true, true, true, true
  FROM ins_apps AS a
  RETURNING id, app_id, owner_org
),
ch_numbered AS (
  SELECT id, app_id, owner_org, row_number() OVER (ORDER BY app_id) AS rn
  FROM ins_channels
),
ins_cd AS (
  INSERT INTO public.channel_devices (app_id, owner_org, channel_id, device_id, is_self_set, created_at, updated_at)
  SELECT
    c.app_id,
    c.owner_org,
    c.id,
    'pgtap-135-dev-' || g,
    (g % 10 <> 0),
    CASE WHEN g <= 40 AND (g % 10 <> 0) THEN now() - interval '120 days' - (g || ' minutes')::interval
         ELSE now() - ((g % 10000) || ' minutes')::interval END,
    CASE WHEN g <= 40 AND (g % 10 <> 0) THEN now() - interval '120 days' - (g || ' minutes')::interval
         ELSE now() - ((g % 10000) || ' minutes')::interval END
  FROM pg_catalog.generate_series(1, 8000) AS g
  JOIN ch_numbered AS c ON c.rn = ((g - 1) % 20) + 1
),
ins_av AS (
  INSERT INTO public.app_versions (id, app_id, owner_org, name, storage_provider, deleted, manifest_count, created_at, updated_at)
  SELECT
    -1350000 - g,
    c.app_id,
    c.owner_org,
    'v135-' || g,
    'r2-direct',
    (g % 3 = 0),
    0,
    CASE WHEN c.app_id = 'com.pgtap.135.app1'
         THEN now() - interval '30 days' - (g || ' seconds')::interval
         ELSE now() - (g || ' seconds')::interval END,
    now() - (g || ' seconds')::interval
  FROM pg_catalog.generate_series(1, 8000) AS g
  JOIN ch_numbered AS c ON c.rn = ((g - 1) % 20) + 1
)
SELECT count(*) FROM ins_channels;

SET LOCAL session_replication_role = origin;
ANALYZE public.channel_devices;
ANALYZE public.app_versions;

CREATE TEMP TABLE plan_lines (query_key text NOT NULL, line text NOT NULL) ON COMMIT DROP;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN EXPLAIN
    SELECT cd.device_id, cd.channel_id,
      (SELECT pg_catalog.json_build_object('name', ch.name) FROM public.channels AS ch WHERE ch.id = cd.channel_id) AS channels
    FROM public.channel_devices AS cd
    WHERE cd.app_id = 'com.pgtap.135.app1'
    ORDER BY cd.updated_at DESC
    LIMIT 100
  LOOP
    INSERT INTO plan_lines VALUES ('overrides_for_counts', r."QUERY PLAN");
  END LOOP;

  FOR r IN EXPLAIN
    DELETE FROM public.channel_devices
    WHERE is_self_set
      AND updated_at < NOW() - INTERVAL '90 days'
  LOOP
    INSERT INTO plan_lines VALUES ('cleanup_self_set', r."QUERY PLAN");
  END LOOP;

  FOR r IN EXPLAIN
    SELECT id, name, deleted, created_at
    FROM (
      (
        SELECT id, name, deleted, created_at
        FROM public.app_versions
        WHERE app_id = 'com.pgtap.135.app1'
          AND deleted = false
        ORDER BY created_at DESC
        LIMIT 1
      )
      UNION ALL
      (
        SELECT id, name, deleted, created_at
        FROM public.app_versions
        WHERE app_id = 'com.pgtap.135.app1'
          AND deleted = true
        ORDER BY created_at DESC
        LIMIT 1
      )
    ) AS latest
    ORDER BY created_at DESC
    LIMIT 1
  LOOP
    INSERT INTO plan_lines VALUES ('latest_cli_bundle', r."QUERY PLAN");
  END LOOP;

  FOR r IN EXPLAIN
    SELECT id, name, deleted, created_at
    FROM public.app_versions
    WHERE app_id = 'com.pgtap.135.app1'
      AND deleted = false
    ORDER BY created_at DESC
    LIMIT 5
  LOOP
    INSERT INTO plan_lines VALUES ('bundle_list_active', r."QUERY PLAN");
  END LOOP;

  FOR r IN EXPLAIN
    SELECT id, name, deleted, created_at
    FROM public.app_versions
    WHERE app_id = 'com.pgtap.135.app1'
      AND deleted = true
    ORDER BY created_at DESC
    LIMIT 5
  LOOP
    INSERT INTO plan_lines VALUES ('bundle_list_deleted', r."QUERY PLAN");
  END LOOP;

  FOR r IN EXPLAIN
    SELECT cd.device_id, cd.channel_id
    FROM public.channel_devices AS cd
    WHERE cd.app_id = 'com.pgtap.135.app1'
      AND cd.device_id = ANY (ARRAY['pgtap-135-dev-1', 'pgtap-135-dev-21', 'pgtap-135-dev-41']::text[])
  LOOP
    INSERT INTO plan_lines VALUES ('exact_match_devices', r."QUERY PLAN");
  END LOOP;
END;
$$;

SELECT ok(
  EXISTS (
    SELECT 1 FROM plan_lines
    WHERE query_key = 'overrides_for_counts'
      AND line LIKE '%Index Only Scan using idx_channel_devices_app_updated_at_cover%'
  ),
  'list_channel_device_overrides_for_counts uses Index Only Scan on idx_channel_devices_app_updated_at_cover'
);

SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM plan_lines
    WHERE query_key = 'overrides_for_counts'
      AND line LIKE '%Sort%'
  ),
  'list_channel_device_overrides_for_counts needs no Sort step'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM plan_lines
    WHERE query_key = 'cleanup_self_set'
      AND line LIKE '%idx_channel_devices_self_set_expiry%'
  ),
  'cleanup_old_channel_devices delete uses idx_channel_devices_self_set_expiry'
);

SELECT is(
  (
    SELECT count(*)::int FROM plan_lines
    WHERE query_key = 'latest_cli_bundle'
      AND line LIKE '%Index Scan using idx_app_versions_app_deleted_created_at%'
  ),
  2,
  'get_latest_cli_bundle uses Index Scan on idx_app_versions_app_deleted_created_at for both UNION ALL branches'
);

SELECT is(
  (
    SELECT name
    FROM (
      (
        SELECT id, name, deleted, created_at
        FROM public.app_versions
        WHERE app_id = 'com.pgtap.135.app1'
          AND deleted = false
        ORDER BY created_at DESC
        LIMIT 1
      )
      UNION ALL
      (
        SELECT id, name, deleted, created_at
        FROM public.app_versions
        WHERE app_id = 'com.pgtap.135.app1'
          AND deleted = true
        ORDER BY created_at DESC
        LIMIT 1
      )
    ) AS latest
    ORDER BY created_at DESC
    LIMIT 1
  ),
  (
    SELECT name
    FROM public.app_versions
    WHERE app_id = 'com.pgtap.135.app1'
    ORDER BY created_at DESC
    LIMIT 1
  ),
  'get_latest_cli_bundle UNION ALL returns the exact same latest bundle as the unfiltered query'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM plan_lines
    WHERE query_key = 'bundle_list_active'
      AND line LIKE '%Index Scan using idx_app_versions_app_deleted_created_at%'
  ),
  'bundle-list active query (deleted = false) uses Index Scan on idx_app_versions_app_deleted_created_at'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM plan_lines
    WHERE query_key = 'bundle_list_deleted'
      AND line LIKE '%Index Scan using idx_app_versions_app_deleted_created_at%'
  ),
  'bundle-list deleted query (deleted = true) uses Index Scan on idx_app_versions_app_deleted_created_at'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM plan_lines
    WHERE query_key = 'exact_match_devices'
      AND line LIKE '%channel_devices_app_id_device_id_key%'
  ),
  'exact-match (app_id, device_id = ANY(...)) lookups still use channel_devices_app_id_device_id_key'
);

SELECT * FROM finish();

ROLLBACK;
