BEGIN;

SELECT plan(17);

-- 1. All 6 new composite indexes exist and are valid on fresh/small databases.
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_stats_app_id_action_created_at' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_stats_app_id_version_name_created_at' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_audit_logs_table_record_created_at' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_audit_logs_org_table_operation_created_at' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_build_requests_owner_org_created_at' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_devices_app_id_updated_at' AND i.indisvalid
  ),
  'all 6 composite indexes exist and are valid'
);

-- 2. Verify exact index definitions (columns and sort order).
SELECT ok(
  pg_catalog.pg_get_indexdef('public.idx_stats_app_id_action_created_at'::regclass)
    LIKE '%ON public.stats USING btree (app_id, action, created_at)%',
  'idx_stats_app_id_action_created_at covers (app_id, action, created_at)'
);

SELECT ok(
  pg_catalog.pg_get_indexdef('public.idx_stats_app_id_version_name_created_at'::regclass)
    LIKE '%ON public.stats USING btree (app_id, version_name, created_at)%',
  'idx_stats_app_id_version_name_created_at covers (app_id, version_name, created_at)'
);

SELECT ok(
  pg_catalog.pg_get_indexdef('public.idx_audit_logs_table_record_created_at'::regclass)
    LIKE '%ON public.audit_logs USING btree (table_name, record_id, created_at DESC)%',
  'idx_audit_logs_table_record_created_at covers (table_name, record_id, created_at DESC)'
);

SELECT ok(
  pg_catalog.pg_get_indexdef('public.idx_audit_logs_org_table_operation_created_at'::regclass)
    LIKE '%ON public.audit_logs USING btree (org_id, table_name, operation, created_at DESC)%',
  'idx_audit_logs_org_table_operation_created_at covers (org_id, table_name, operation, created_at DESC)'
);

SELECT ok(
  pg_catalog.pg_get_indexdef('public.idx_build_requests_owner_org_created_at'::regclass)
    LIKE '%ON public.build_requests USING btree (owner_org, created_at DESC)%',
  'idx_build_requests_owner_org_created_at covers (owner_org, created_at DESC)'
);

SELECT ok(
  pg_catalog.pg_get_indexdef('public.idx_devices_app_id_updated_at'::regclass)
    LIKE '%ON public.devices USING btree (app_id, updated_at DESC)%',
  'idx_devices_app_id_updated_at covers (app_id, updated_at DESC)'
);

-- 3. Strictly superseded leading-prefix indexes were cleaned up once replacements became valid.
SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN (
        'idx_stats_app_id_action',
        'idx_stats_app_id_version_name',
        'idx_audit_logs_table_name',
        'idx_build_requests_org'
      )
  ),
  'strictly superseded prefix indexes are dropped once replacements are valid'
);

-- 3b. The partial onboarding-signals devices index is intentionally kept next to the full one.
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'idx_devices_app_onboarding_signals_updated_at'
      AND i.indisvalid
      AND i.indpred IS NOT NULL
  ),
  'partial idx_devices_app_onboarding_signals_updated_at is kept (valid, still partial)'
);

-- 4. Drift guard: every public.stats_action enum value matching LIKE '%fail%' is listed in get_release_live_failures.sql.
SELECT is(
  (
    SELECT pg_catalog.array_agg(e.enumlabel::text ORDER BY e.enumlabel::text)
    FROM pg_catalog.pg_enum e
    JOIN pg_catalog.pg_type t ON t.oid = e.enumtypid
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public'
      AND t.typname = 'stats_action'
      AND e.enumlabel::text LIKE '%fail%'
  ),
  ARRAY[
    'app_initialization_failure',
    'canonical_path_fail',
    'checksum_fail',
    'decrypt_fail',
    'directory_path_fail',
    'download_fail',
    'download_manifest_brotli_fail',
    'download_manifest_checksum_fail',
    'download_manifest_file_fail',
    'finish_download_fail',
    'low_mem_fail',
    'manifest_path_fail',
    'set_fail',
    'unzip_fail',
    'update_fail',
    'windows_path_fail'
  ]::text[],
  'public.stats_action %fail% enum values match the exact sargable list in get_release_live_failures.sql'
);

-- 5. Deterministic EXPLAIN plan verification for all 6 indexes.
CREATE OR REPLACE FUNCTION pg_temp.explain_text(p_sql text)
RETURNS text
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_line text;
  v_out text := '';
BEGIN
  FOR v_line IN EXECUTE 'EXPLAIN (FORMAT TEXT) ' || p_sql LOOP
    v_out := v_out || v_line || E'\n';
  END LOOP;
  RETURN v_out;
END;
$$;

CREATE TEMP TABLE idx136_fx ON COMMIT DROP AS
SELECT
  'com.pgtap.136.app'::varchar AS app_id,
  'com.pgtap.136.other'::varchar AS other_app_id,
  '10000000-0000-4000-8000-000000136001'::uuid AS org_id,
  '10000000-0000-4000-8000-000000136002'::uuid AS other_org_id,
  '10000000-0000-4000-8000-000000136099'::uuid AS user_id,
  'cus_pgtap_136_' || substr(gen_random_uuid()::text, 1, 8) AS customer_id,
  'cus_pgtap_136_other_' || substr(gen_random_uuid()::text, 1, 8) AS other_customer_id;

SET LOCAL session_replication_role = replica;

INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT customer_id, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '7 days'
FROM idx136_fx
UNION ALL
SELECT other_customer_id, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '7 days'
FROM idx136_fx;

INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
SELECT org_id, user_id, 'pgtap-136-org', 'pgtap-136@example.com', customer_id
FROM idx136_fx
UNION ALL
SELECT other_org_id, user_id, 'pgtap-136-other-org', 'pgtap-136-other@example.com', other_customer_id
FROM idx136_fx;

INSERT INTO public.apps (app_id, owner_org, name, icon_url)
SELECT app_id, org_id, 'pgTAP 136 App', ''
FROM idx136_fx
UNION ALL
SELECT other_app_id, other_org_id, 'pgTAP 136 Other App', ''
FROM idx136_fx;

INSERT INTO public.devices (updated_at, device_id, app_id, platform, plugin_version, version_name, default_channel, is_prod, is_emulator)
SELECT
  TIMESTAMPTZ '2026-12-30 00:00:00+00' - (g * interval '5 minutes'),
  'pgtap136-dev-' || lpad(g::text, 5, '0'),
  f.app_id,
  'ios'::public.platform_os,
  '7.0.0',
  '1.0.' || (g % 11)::text,
  CASE WHEN g % 4 = 0 THEN 'production' ELSE 'beta' END,
  true,
  false
FROM idx136_fx f
CROSS JOIN generate_series(1, 3000) AS g;

INSERT INTO public.stats (created_at, action, device_id, app_id, version_name)
SELECT
  TIMESTAMPTZ '2026-12-30 00:00:00+00' - (g * interval '4 minutes'),
  (CASE
    WHEN g % 250 = 0 THEN 'download_fail'
    WHEN g % 250 = 1 THEN 'unzip_fail'
    WHEN g % 4 = 0 THEN 'set'
    WHEN g % 4 = 1 THEN 'get'
    WHEN g % 4 = 2 THEN 'download_50'
    ELSE 'download_complete'
  END)::public.stats_action,
  'pgtap136-dev-' || lpad(((g % 3000) + 1)::text, 5, '0'),
  f.app_id,
  '1.0.' || (g % 11)::text
FROM idx136_fx f
CROSS JOIN generate_series(1, 8000) AS g;

INSERT INTO public.audit_logs (created_at, table_name, record_id, operation, org_id, actor_type)
SELECT
  TIMESTAMPTZ '2026-12-30 00:00:00+00' - (g * interval '10 minutes'),
  (ARRAY['channels', 'apps', 'app_versions', 'orgs', 'org_users'])[1 + (g % 5)],
  'rec-' || (g % 199)::text,
  CASE WHEN g % 20 = 0 THEN 'DELETE' WHEN g % 3 = 0 THEN 'INSERT' ELSE 'UPDATE' END,
  f.org_id,
  'user'
FROM idx136_fx f
CROSS JOIN generate_series(1, 6000) AS g;

INSERT INTO public.build_requests (
  id, created_at, updated_at, app_id, owner_org, requested_by, platform, status,
  upload_session_key, upload_path, upload_url, upload_expires_at
)
SELECT
  gen_random_uuid(),
  TIMESTAMPTZ '2026-12-30 00:00:00+00' - (g * interval '15 minutes'),
  TIMESTAMPTZ '2026-12-30 00:00:00+00' - (g * interval '15 minutes'),
  CASE WHEN g % 10 = 0 THEN f.app_id ELSE f.other_app_id END,
  CASE WHEN g % 10 = 0 THEN f.org_id ELSE f.other_org_id END,
  f.user_id,
  CASE WHEN g % 2 = 0 THEN 'ios' ELSE 'android' END,
  'succeeded',
  'pgtap136-sess-' || g::text,
  'pgtap136/' || g::text,
  'https://example.com/pgtap136/' || g::text,
  TIMESTAMPTZ '2026-12-31 00:00:00+00'
FROM idx136_fx f
CROSS JOIN generate_series(1, 5000) AS g;

SET LOCAL session_replication_role = origin;

ANALYZE public.devices;
ANALYZE public.stats;
ANALYZE public.audit_logs;
ANALYZE public.build_requests;

SET LOCAL enable_seqscan = off;

SELECT ok(
  pg_temp.explain_text($q$
    SELECT action::text, count(*)
    FROM public.stats
    WHERE app_id = 'com.pgtap.136.app'
      AND action = ANY(ARRAY['download_fail', 'unzip_fail']::public.stats_action[])
      AND created_at >= TIMESTAMPTZ '2026-12-27 00:00:00+00'
      AND created_at < TIMESTAMPTZ '2026-12-30 00:00:00+00'
    GROUP BY action
  $q$) LIKE '%idx_stats_app_id_action_created_at%',
  'EXPLAIN picks idx_stats_app_id_action_created_at for action+window stats queries'
);

SELECT ok(
  pg_temp.explain_text($q$
    SELECT s.action::text AS action, count(*) AS count
    FROM public.stats s
    WHERE s.app_id = 'com.pgtap.136.app'
      AND s.version_name = '1.0.3'
      AND s.created_at >= TIMESTAMPTZ '2026-12-27 00:00:00+00'
      AND s.created_at < TIMESTAMPTZ '2026-12-30 00:00:00+00'
      AND s.action = ANY(ARRAY[
        'app_initialization_failure', 'canonical_path_fail', 'checksum_fail', 'decrypt_fail',
        'directory_path_fail', 'download_fail', 'download_manifest_brotli_fail',
        'download_manifest_checksum_fail', 'download_manifest_file_fail', 'finish_download_fail',
        'low_mem_fail', 'manifest_path_fail', 'set_fail', 'unzip_fail', 'update_fail',
        'windows_path_fail'
      ]::public.stats_action[])
      AND EXISTS (
        SELECT 1 FROM public.devices d
        WHERE d.app_id = s.app_id
          AND d.device_id = s.device_id
          AND d.default_channel = 'production'
      )
    GROUP BY s.action
    ORDER BY count DESC
    LIMIT 10
  $q$) ~ '(idx_stats_app_id_action_created_at|idx_stats_app_id_version_name_created_at)',
  'EXPLAIN picks a new composite stats index for sargable get_release_live_failures query'
);

SELECT ok(
  pg_temp.explain_text($q$
    SELECT action::text, count(*)
    FROM public.stats
    WHERE app_id = 'com.pgtap.136.app'
      AND version_name = '1.0.3'
      AND created_at >= TIMESTAMPTZ '2026-12-29 00:00:00+00'
      AND created_at < TIMESTAMPTZ '2026-12-30 00:00:00+00'
    GROUP BY action
  $q$) LIKE '%idx_stats_app_id_version_name_created_at%',
  'EXPLAIN picks idx_stats_app_id_version_name_created_at for version+window stats queries'
);

SELECT ok(
  pg_temp.explain_text($q$
    SELECT id, operation, created_at
    FROM public.audit_logs
    WHERE table_name = 'channels'
      AND record_id = 'rec-42'
    ORDER BY created_at DESC
    LIMIT 20
  $q$) LIKE '%idx_audit_logs_table_record_created_at%',
  'EXPLAIN picks idx_audit_logs_table_record_created_at for channel audit history queries'
);

SELECT ok(
  pg_temp.explain_text($q$
    SELECT id, table_name, operation, created_at
    FROM public.audit_logs
    WHERE org_id = '10000000-0000-4000-8000-000000136001'::uuid
      AND table_name = 'channels'
      AND operation = 'DELETE'
    ORDER BY created_at DESC
    LIMIT 25
  $q$) LIKE '%idx_audit_logs_org_table_operation_created_at%',
  'EXPLAIN picks idx_audit_logs_org_table_operation_created_at for filtered org audit queries'
);

SELECT ok(
  pg_temp.explain_text($q$
    SELECT id, app_id, status, created_at
    FROM public.build_requests
    WHERE owner_org = '10000000-0000-4000-8000-000000136001'::uuid
      AND created_at >= TIMESTAMPTZ '2026-12-23 00:00:00+00'
      AND created_at <= TIMESTAMPTZ '2026-12-30 00:00:00+00'
    ORDER BY created_at DESC
    LIMIT 25
  $q$) LIKE '%idx_build_requests_owner_org_created_at%',
  'EXPLAIN picks idx_build_requests_owner_org_created_at for org build window queries'
);

SELECT ok(
  pg_temp.explain_text($q$
    SELECT device_id, updated_at
    FROM public.devices
    WHERE app_id = 'com.pgtap.136.app'
      AND updated_at > TIMESTAMPTZ '2026-12-29 12:00:00+00'
    ORDER BY updated_at DESC, device_id ASC
    LIMIT 51
  $q$) LIKE '%idx_devices_app_id_updated_at%',
  'EXPLAIN picks idx_devices_app_id_updated_at for app device recency/activity queries'
);

SELECT * FROM finish();

ROLLBACK;
