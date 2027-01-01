BEGIN;

SELECT plan(40);

-- 1. SQL hash helpers: parity and parallel safety.
SELECT is(
  public.delta_entry_key('orgs/a/apps/b/delta/x.js', 'x.js', 'abc'),
  pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.json_build_array('orgs/a/apps/b/delta/x.js', 'x.js', 'abc')::text, 'UTF8')),
  'delta_entry_key computes exact SHA-256 over JSON array'
);

SELECT is(
  (SELECT provolatile::text || ':' || proparallel::text || ':' || l.lanname
   FROM pg_catalog.pg_proc p
   JOIN pg_catalog.pg_language l ON l.oid = p.prolang
   WHERE p.oid = 'public.delta_entry_key(text,text,text)'::regprocedure),
  'i:s:sql',
  'delta_entry_key is IMMUTABLE PARALLEL SAFE SQL'
);

SELECT is(
  (SELECT provolatile::text || ':' || proparallel::text || ':' || l.lanname
   FROM pg_catalog.pg_proc p
   JOIN pg_catalog.pg_language l ON l.oid = p.prolang
   WHERE p.oid = 'public.delta_path_key(text)'::regprocedure),
  'i:r:sql',
  'delta_path_key stays IMMUTABLE PARALLEL RESTRICTED SQL'
);

SELECT is(
  public.delta_path_key('orgs/a/apps/b/delta/%2Ehtaccess'),
  public.delta_path_key('orgs/a/apps/b/delta/.htaccess'),
  'delta_path_key canonicalizes percent-encoded paths'
);

SELECT is(
  public.delta_path_key(NULL::text),
  NULL::bytea,
  'delta_path_key preserves NULL input'
);

-- 2. delta_files_compact_on_insert_enabled execute ACL.
SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.delta_files_compact_on_insert_enabled()', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.delta_files_compact_on_insert_enabled()', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.delta_files_compact_on_insert_enabled()', 'EXECUTE'),
  'delta_files_compact_on_insert_enabled is executable only by service_role'
);

-- 3. plugin_state_sync_delta_files_ins trigger dropped.
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid = 'public.delta_files'::regclass
      AND t.tgname = 'plugin_state_sync_delta_files_ins'
      AND NOT t.tgisinternal
  ),
  'plugin_state_sync_delta_files_ins trigger is removed'
);

-- 4. Auth/RBAC helpers are STABLE.
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.find_apikey_by_value(text)'::regprocedure),
  's',
  'find_apikey_by_value is STABLE'
);
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.check_apikey_hashed_key_enforcement(public.apikeys)'::regprocedure),
  's',
  'check_apikey_hashed_key_enforcement is STABLE'
);
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.rbac_check_permission_request(text,uuid,character varying,bigint)'::regprocedure),
  's',
  'rbac_check_permission_request is STABLE'
);
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.rbac_check_permission_direct(text,uuid,uuid,character varying,bigint,text)'::regprocedure),
  's',
  'rbac_check_permission_direct is STABLE'
);
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.rbac_check_permission(text,uuid,character varying,bigint)'::regprocedure),
  's',
  'rbac_check_permission is STABLE'
);
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.is_allowed_capgkey(text,text[])'::regprocedure),
  's',
  'is_allowed_capgkey(text,text[]) is STABLE'
);
SELECT is(
  (SELECT provolatile::text FROM pg_catalog.pg_proc WHERE oid = 'public.is_allowed_capgkey(text,text[],character varying)'::regprocedure),
  's',
  'is_allowed_capgkey(text,text[],varchar) is STABLE'
);

-- 5. Expected indexes exist and are valid on fresh/small databases.
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'delta_files_entry_key_cover_idx' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'delta_files_path_key_cover_idx' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    -- Superseded by the full idx_devices_app_id_updated_at (same keys) in 20270101030500.
    WHERE c.relname IN ('idx_devices_app_onboarding_signals_updated_at', 'idx_devices_app_id_updated_at') AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'idx_daily_version_app_id_date_installed' AND i.indisvalid
  )
  AND EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = 'idx_channel_devices_normalized_device_id_app' AND i.indisvalid
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'idx_channel_devices_app_normalized_device_id'
  ),
  'all five optimization indexes exist and are valid on fresh/small DBs (old channel_devices index dropped)'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    WHERE i.indexrelid = pg_catalog.to_regclass('public.idx_version_meta_late_recorded')
      AND i.indrelid = 'public.version_meta'::regclass
      AND i.indisvalid AND i.indpred IS NOT NULL
      AND i.indnkeyatts = 2 AND i.indnatts = 2
      AND pg_catalog.pg_get_indexdef(i.indexrelid, 1, false) = 'app_id'
      AND pg_catalog.pg_get_indexdef(i.indexrelid, 2, false) = 'recorded_at'
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = pg_catalog.format('("timestamp" < (recorded_at - %L::interval))', interval '1 hour')
  ),
  'hourly storage freshness indexes only writes recorded more than an hour late'
);

-- 6. delta_gc_unreferenced_paths and batched delta_gc_claim_unsettled behavior.
CREATE TEMP TABLE gc_fx ON COMMIT DROP AS
SELECT
  'com.pgtap.124.gc'::varchar AS app_id,
  gen_random_uuid() AS org_id,
  'cus_pgtap_124_gc_' || substr(gen_random_uuid()::text, 1, 8) AS customer_id;

INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT customer_id, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM gc_fx;
INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
SELECT org_id, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-gc', 'pgtap-124-gc@example.com', customer_id FROM gc_fx;
INSERT INTO public.apps (app_id, owner_org, name, icon_url)
SELECT app_id, org_id, 'GC Test', '' FROM gc_fx;

INSERT INTO public.app_versions (id, app_id, owner_org, name, storage_provider, deleted, deleted_at, manifest_count, created_at, updated_at)
SELECT v.id, f.app_id, f.org_id, v.name, 'r2-direct', v.deleted, v.deleted_at, 1, now() - interval '20 days', now() - interval '20 days'
FROM gc_fx f
CROSS JOIN (VALUES
  (-124001::bigint, 'pgtap-124-live-old', false, NULL::timestamptz),
  (-124002::bigint, 'pgtap-124-deleted-recent', true, now() - interval '2 days'),
  (-124003::bigint, 'pgtap-124-deleted-old', true, now() - interval '15 days')
) AS v(id, name, deleted, deleted_at);

INSERT INTO public.delta_files (id, app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)
SELECT d.id, f.app_id, d.path, d.name, 'h', 10, public.delta_path_key(d.path), public.delta_entry_key(d.path, d.name, 'h')
FROM gc_fx f
CROSS JOIN (VALUES
  (-124101::bigint, 'orgs/x/apps/y/delta/pgtap124_live_old.js', 'pgtap124_live_old.js'),
  (-124102::bigint, 'orgs/x/apps/y/delta/pgtap124_recent.js', 'pgtap124_recent.js'),
  (-124103::bigint, 'orgs/x/apps/y/delta/pgtap124_expired.js', 'pgtap124_expired.js')
) AS d(id, path, name);

INSERT INTO public.version_files (app_version_id, file_ids) VALUES
  (-124001, ARRAY[-124101::bigint]),
  (-124002, ARRAY[-124102::bigint]),
  (-124003, ARRAY[-124103::bigint]);

SELECT is(
  (SELECT pg_catalog.array_agg(p ORDER BY p)
   FROM pg_catalog.unnest(public.delta_gc_unreferenced_paths(ARRAY[
     'orgs/x/apps/y/delta/pgtap124_live_old.js',
     'orgs/x/apps/y/delta/pgtap124_recent.js',
     'orgs/x/apps/y/delta/pgtap124_expired.js',
     'orgs/x/apps/y/delta/pgtap124_orphan.js',
     'orgs/x/apps/y/delta/pgtap124_orphan.js'
   ])) AS p),
  ARRAY[
    'orgs/x/apps/y/delta/pgtap124_expired.js',
    'orgs/x/apps/y/delta/pgtap124_orphan.js'
  ]::text[],
  'delta_gc_unreferenced_paths keeps live and <7d deleted files and drops expired/orphan duplicates'
);

SELECT is(
  public.delta_gc_unreferenced_paths(NULL::text[]),
  '{}'::text[],
  'delta_gc_unreferenced_paths handles NULL input'
);

-- Exercise Stage 2 (> 32 surviving candidates) with 40 non-hot kept files and 5 unreferenced files.
INSERT INTO public.app_versions (id, app_id, owner_org, name, storage_provider, deleted, deleted_at, manifest_count, created_at, updated_at)
SELECT -124004::bigint, f.app_id, f.org_id, 'pgtap-124-stage2-kept', 'r2-direct', true, now() - interval '2 days', 40, now() - interval '20 days', now() - interval '20 days'
FROM gc_fx f;

INSERT INTO public.delta_files (id, app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)
SELECT
  -124200 - g,
  f.app_id,
  'orgs/x/apps/y/delta/pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js',
  'pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js',
  'h',
  10,
  public.delta_path_key('orgs/x/apps/y/delta/pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js'),
  public.delta_entry_key('orgs/x/apps/y/delta/pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js', 'pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js', 'h')
FROM gc_fx f
CROSS JOIN pg_catalog.generate_series(1, 45) AS g;

INSERT INTO public.version_files (app_version_id, file_ids)
SELECT -124004::bigint, pg_catalog.array_agg((-124200 - g)::bigint ORDER BY g)
FROM pg_catalog.generate_series(1, 40) AS g;

SELECT is(
  (SELECT pg_catalog.array_agg(p ORDER BY p)
   FROM pg_catalog.unnest(public.delta_gc_unreferenced_paths(
     (SELECT pg_catalog.array_agg('orgs/x/apps/y/delta/pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js' ORDER BY g)
      FROM pg_catalog.generate_series(1, 45) AS g)
   )) AS p),
  (SELECT pg_catalog.array_agg('orgs/x/apps/y/delta/pgtap124_s2_' || pg_catalog.lpad(g::text, 2, '0') || '.js' ORDER BY g)
   FROM pg_catalog.generate_series(41, 45) AS g),
  'delta_gc_unreferenced_paths stage 2 (>32 candidates) keeps non-hot kept files and returns only orphans'
);

INSERT INTO public.delta_gc_unsettled_deletes (path, app_id, recorded_at, checks)
SELECT v.path, f.app_id, now() - interval '2 hours', 0
FROM gc_fx f
CROSS JOIN (VALUES
  ('orgs/x/apps/y/delta/pgtap124_live_old.js'),
  ('orgs/x/apps/y/delta/pgtap124_orphan.js')
) AS v(path);

SELECT results_eq(
  $$SELECT path, referenced FROM public.delta_gc_claim_unsettled(20)
    WHERE path IN ('orgs/x/apps/y/delta/pgtap124_live_old.js', 'orgs/x/apps/y/delta/pgtap124_orphan.js')
    ORDER BY path$$,
  $$VALUES
    ('orgs/x/apps/y/delta/pgtap124_live_old.js'::text, true),
    ('orgs/x/apps/y/delta/pgtap124_orphan.js'::text, false)$$,
  'batched delta_gc_claim_unsettled reports referenced vs unreferenced accurately'
);

-- 7. plugin_state_sync_delta_files_upd skips soft-deleted versions and 0-row updates.
INSERT INTO private.settings (name, value) VALUES ('CAPGO_PLUGIN_STATE_SYNC_ENABLED', 'true')
ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value;
DELETE FROM public.plugin_state_sync_pending WHERE app_id = (SELECT app_id FROM gc_fx);

UPDATE public.delta_files SET file_size = 99 WHERE id = -124103;
SELECT is(
  (SELECT count(*)::int FROM public.plugin_state_sync_pending WHERE kind = 'manifest' AND ref = '-124003'),
  0,
  'delta_files UPDATE skips already soft-deleted versions in enqueue_plugin_state_sync'
);

UPDATE public.delta_files SET file_size = 99 WHERE id = -124101;
SELECT is(
  (SELECT count(*)::int FROM public.plugin_state_sync_pending WHERE kind = 'manifest' AND ref = '-124001'),
  1,
  'delta_files UPDATE still enqueues live versions when file_size changes'
);

-- 8. audit_log_trigger still attributes real API-key updates and skips background counter updates.
INSERT INTO public.apikeys (id, user_id, key, name, rbac_id) VALUES
  (124001, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-key', 'pgtap-124', '00000000-0000-4000-8000-000000124001');
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
SELECT 'apikey', '00000000-0000-4000-8000-000000124001', r.id, 'org', gc_fx.org_id, '6aa76066-55ef-4238-ade6-0b32334a4097'
FROM public.roles r, gc_fx WHERE r.name = 'org_admin' LIMIT 1;

SELECT set_config('request.headers', '{"capgkey":"pgtap-124-key"}', true);
UPDATE public.apps SET channel_device_count = channel_device_count + 1 WHERE app_id = (SELECT app_id FROM gc_fx);
SELECT is(
  (SELECT count(*)::int FROM public.audit_logs WHERE record_id = (SELECT app_id FROM gc_fx) AND actor_apikey_id = 124001),
  0,
  'audit_log_trigger skips background counter updates on apps'
);

UPDATE public.apps SET name = 'pgtap-124-renamed' WHERE app_id = (SELECT app_id FROM gc_fx);
SELECT is(
  (SELECT count(*)::int FROM public.audit_logs WHERE record_id = (SELECT app_id FROM gc_fx) AND actor_type = 'apikey' AND actor_apikey_id = 124001),
  1,
  'audit_log_trigger attributes real API-key updates without calling is_allowed_capgkey three times'
);

-- Inherited permission via role_hierarchy (no direct role_permissions on parent role).
INSERT INTO public.roles (name, scope_type, priority_rank, is_assignable)
VALUES ('pgtap_124_inherited_parent', 'org', 999, false);
INSERT INTO public.role_hierarchy (parent_role_id, child_role_id)
SELECT p.id, c.id
FROM public.roles p, public.roles c
WHERE p.name = 'pgtap_124_inherited_parent' AND c.name = 'org_admin';
INSERT INTO public.apikeys (id, user_id, key, name, rbac_id) VALUES
  (124002, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-key-inherited', 'pgtap-124-inherited', '00000000-0000-4000-8000-000000124002');
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
SELECT 'apikey', '00000000-0000-4000-8000-000000124002', r.id, 'org', gc_fx.org_id, '6aa76066-55ef-4238-ade6-0b32334a4097'
FROM public.roles r, gc_fx WHERE r.name = 'pgtap_124_inherited_parent' LIMIT 1;

SELECT set_config('request.headers', '{"capgkey":"pgtap-124-key-inherited"}', true);
UPDATE public.apps SET name = 'pgtap-124-renamed-inherited' WHERE app_id = (SELECT app_id FROM gc_fx);
SELECT is(
  (SELECT count(*)::int FROM public.audit_logs WHERE record_id = (SELECT app_id FROM gc_fx) AND actor_type = 'apikey' AND actor_apikey_id = 124002),
  1,
  'audit_log_trigger attributes API-key updates when write permission is inherited via role_hierarchy'
);

-- 9. enqueue_app_onboarding_refreshes uses 10-min cadence for incomplete apps and 6-hour cadence for settled apps.
CREATE TEMP TABLE onb_fx ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS org_id,
  'cus_pgtap_124_' || substr(gen_random_uuid()::text, 1, 8) AS customer_id;

INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT customer_id, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM onb_fx;
INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
SELECT org_id, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-onb', 'pgtap-124@example.com', customer_id FROM onb_fx;

INSERT INTO public.apps (app_id, owner_org, name, icon_url, need_onboarding, onboarding)
SELECT 'com.pgtap.124.settled', org_id, 'Settled', '', false, '{"setup":{"outcome":"completed"}}'::jsonb FROM onb_fx
UNION ALL
SELECT 'com.pgtap.124.active', org_id, 'Active', '', true, '{"setup":{"outcome":"in_progress"}}'::jsonb FROM onb_fx;

INSERT INTO public.app_onboarding (app_id, refreshed_at, queued_refresh_at) VALUES
  ('com.pgtap.124.settled', now() - interval '30 minutes', NULL),
  ('com.pgtap.124.active', now() - interval '30 minutes', NULL);

SELECT public.enqueue_app_onboarding_refreshes(500);
SELECT is(
  (SELECT count(*)::int FROM public.app_onboarding WHERE app_id = 'com.pgtap.124.active' AND queued_refresh_at IS NOT NULL),
  1,
  'incomplete onboarding apps stay on the 10-minute refresh cadence'
);
SELECT is(
  (SELECT count(*)::int FROM public.app_onboarding WHERE app_id = 'com.pgtap.124.settled' AND queued_refresh_at IS NOT NULL),
  0,
  'settled onboarding apps wait for the 6-hour refresh cadence'
);

-- 10. channel_forced_devices_manageable_scopes() and channel_devices write RLS parity.
SELECT ok(
  (SELECT provolatile = 's' AND prosecdef
   FROM pg_catalog.pg_proc
   WHERE oid = 'public.channel_forced_devices_manageable_scopes()'::regprocedure)
  AND pg_catalog.has_function_privilege('anon', 'public.channel_forced_devices_manageable_scopes()', 'EXECUTE')
  AND pg_catalog.has_function_privilege('authenticated', 'public.channel_forced_devices_manageable_scopes()', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.channel_forced_devices_manageable_scopes()', 'EXECUTE'),
  'channel_forced_devices_manageable_scopes() is STABLE SECURITY DEFINER with expected grants'
);

CREATE TEMP TABLE cd_fx ON COMMIT DROP AS
SELECT
  gen_random_uuid() AS org_a,
  gen_random_uuid() AS org_b,
  gen_random_uuid() AS org_2fa,
  'cus_pgtap_124_a_' || substr(gen_random_uuid()::text, 1, 8) AS cust_a,
  'cus_pgtap_124_b_' || substr(gen_random_uuid()::text, 1, 8) AS cust_b,
  'cus_pgtap_124_2fa_' || substr(gen_random_uuid()::text, 1, 8) AS cust_2fa,
  gen_random_uuid() AS user_no_2fa;

INSERT INTO auth.users (id, email, aud, role, email_confirmed_at, created_at, updated_at)
SELECT user_no_2fa, 'pgtap-124-no2fa@example.com', 'authenticated', 'authenticated', now(), now(), now() FROM cd_fx;
INSERT INTO public.users (id, email)
SELECT user_no_2fa, 'pgtap-124-no2fa@example.com' FROM cd_fx
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT cust_a, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM cd_fx
UNION ALL
SELECT cust_b, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM cd_fx
UNION ALL
SELECT cust_2fa, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM cd_fx;

INSERT INTO public.orgs (id, created_by, name, management_email, customer_id, enforcing_2fa)
SELECT org_a, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, 'pgtap-124-org-a', 'pgtap-124-a@example.com', cust_a, false FROM cd_fx
UNION ALL
SELECT org_b, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, 'pgtap-124-org-b', 'pgtap-124-b@example.com', cust_b, false FROM cd_fx
UNION ALL
SELECT org_2fa, user_no_2fa, 'pgtap-124-org-2fa', 'pgtap-124-2fa@example.com', cust_2fa, false FROM cd_fx;

INSERT INTO public.apps (app_id, owner_org, name, icon_url)
SELECT 'com.pgtap.124.a1', org_a, 'A1', '' FROM cd_fx
UNION ALL
SELECT 'com.pgtap.124.a2', org_a, 'A2', '' FROM cd_fx
UNION ALL
SELECT 'com.pgtap.124.b1', org_b, 'B1', '' FROM cd_fx
UNION ALL
SELECT 'com.pgtap.124.2fa', org_2fa, '2FA', '' FROM cd_fx;

INSERT INTO public.channels (app_id, owner_org, created_by, name, public, ios, android, electron)
SELECT 'com.pgtap.124.a1', org_a, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, 'ch-a1', true, true, true, true FROM cd_fx
UNION ALL
SELECT 'com.pgtap.124.a2', org_a, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, 'ch-a2', true, true, true, true FROM cd_fx
UNION ALL
SELECT 'com.pgtap.124.b1', org_b, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid, 'ch-b1', true, true, true, true FROM cd_fx
UNION ALL
SELECT 'com.pgtap.124.2fa', org_2fa, user_no_2fa, 'ch-2fa', true, true, true, true FROM cd_fx;

INSERT INTO public.channel_devices (app_id, owner_org, channel_id, device_id)
SELECT c.app_id, c.owner_org, c.id, 'pgtap-dev-1'
FROM public.channels c
WHERE c.app_id IN ('com.pgtap.124.a1', 'com.pgtap.124.a2', 'com.pgtap.124.b1');

INSERT INTO public.apikeys (id, user_id, key, name, rbac_id, expires_at) VALUES
  (124101, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-cd-org-admin', 'cd-org', '00000000-0000-4000-8000-000000124101', NULL),
  (124102, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-cd-app-admin', 'cd-app', '00000000-0000-4000-8000-000000124102', NULL),
  (124103, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-cd-no-org-bind', 'cd-nobind', '00000000-0000-4000-8000-000000124103', NULL),
  (124104, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-124-cd-expired', 'cd-exp', '00000000-0000-4000-8000-000000124104', now() - interval '1 hour');

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by)
SELECT 'apikey', '00000000-0000-4000-8000-000000124101'::uuid, r.id, 'org', f.org_a, NULL::uuid, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid
FROM public.roles r, cd_fx f WHERE r.name = 'org_admin'
UNION ALL
SELECT 'apikey', '00000000-0000-4000-8000-000000124102'::uuid, r.id, 'app', f.org_a, a.id, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid
FROM public.roles r, cd_fx f, public.apps a WHERE r.name = 'app_admin' AND a.app_id = 'com.pgtap.124.a1'
UNION ALL
SELECT 'apikey', '00000000-0000-4000-8000-000000124104'::uuid, r.id, 'org', f.org_a, NULL::uuid, '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid
FROM public.roles r, cd_fx f WHERE r.name = 'org_admin';

-- Deny ch-a2 for org_admin key, allow ch-a2 for app_admin key (has org_a binding),
-- and allow ch-a2 for no-org-bind key (must NOT apply without an org_a binding).
INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
SELECT 'apikey', v.principal_id, c.id, public.rbac_perm_channel_manage_forced_devices(), v.is_allowed
FROM public.channels c
CROSS JOIN (VALUES
  ('00000000-0000-4000-8000-000000124101'::uuid, false),
  ('00000000-0000-4000-8000-000000124102'::uuid, true)
) AS v(principal_id, is_allowed)
WHERE c.app_id = 'com.pgtap.124.a2';

SET LOCAL session_replication_role = replica;
INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
SELECT 'apikey', '00000000-0000-4000-8000-000000124103'::uuid, c.id, public.rbac_perm_channel_manage_forced_devices(), true
FROM public.channels c
WHERE c.app_id = 'com.pgtap.124.a2';
SET LOCAL session_replication_role = origin;

SELECT set_config('tests.scope_a1', (SELECT c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text FROM public.channels c WHERE c.app_id = 'com.pgtap.124.a1'), true);
SELECT set_config('tests.scope_a2', (SELECT c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text FROM public.channels c WHERE c.app_id = 'com.pgtap.124.a2'), true);
SELECT set_config('tests.scope_b1', (SELECT c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text FROM public.channels c WHERE c.app_id = 'com.pgtap.124.b1'), true);
SELECT set_config('tests.scope_2fa', (SELECT c.id::text || '|' || c.owner_org::text || '|' || c.app_id::text FROM public.channels c WHERE c.app_id = 'com.pgtap.124.2fa'), true);
SELECT set_config('tests.org_b', (SELECT org_b::text FROM cd_fx), true);
SELECT set_config('tests.org_2fa', (SELECT org_2fa::text FROM cd_fx), true);
SELECT set_config('tests.user_no_2fa', (SELECT user_no_2fa::text FROM cd_fx), true);

SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.headers', '{"capgkey":"pgtap-124-cd-org-admin"}', true);

SELECT ok(
  (current_setting('tests.scope_a1') = ANY(public.channel_forced_devices_manageable_scopes()))
  AND NOT (current_setting('tests.scope_b1') = ANY(public.channel_forced_devices_manageable_scopes())),
  'org_admin API key scopes include org_a channels and exclude org_b channels'
);

SELECT ok(
  NOT (current_setting('tests.scope_a2') = ANY(public.channel_forced_devices_manageable_scopes())),
  'channel deny override removes ch-a2 for org_admin API key'
);

SELECT throws_ok(
  $$INSERT INTO public.channel_devices (app_id, owner_org, channel_id, device_id)
    SELECT 'com.pgtap.124.a1', current_setting('tests.org_b')::uuid, split_part(current_setting('tests.scope_b1'), '|', 1)::bigint, 'spoof-channel'$$,
  '42501',
  NULL,
  'channel_devices INSERT rejects spoofed cross-org channel_id mismatch'
);

SELECT lives_ok(
  $$INSERT INTO public.channel_devices (app_id, owner_org, channel_id, device_id)
    SELECT split_part(current_setting('tests.scope_a1'), '|', 3), split_part(current_setting('tests.scope_a1'), '|', 2)::uuid, split_part(current_setting('tests.scope_a1'), '|', 1)::bigint, 'pgtap-dev-new'$$,
  'org_admin API key can insert channel_devices on allowed channel'
);

DELETE FROM public.channel_devices WHERE app_id = 'com.pgtap.124.a2' AND device_id = 'pgtap-dev-1';
RESET ROLE;
SELECT is(
  (SELECT count(*)::int FROM public.channel_devices WHERE app_id = 'com.pgtap.124.a2' AND device_id = 'pgtap-dev-1'),
  1,
  'org_admin API key cannot delete channel_devices on denied override channel'
);

SET LOCAL ROLE anon;
SELECT set_config('request.headers', '{"capgkey":"pgtap-124-cd-app-admin"}', true);
SELECT ok(
  (current_setting('tests.scope_a1') = ANY(public.channel_forced_devices_manageable_scopes()))
  AND (current_setting('tests.scope_a2') = ANY(public.channel_forced_devices_manageable_scopes())),
  'app_admin API key includes its app and allow-override channel when org-bound'
);

SELECT set_config('request.headers', '{"capgkey":"pgtap-124-cd-no-org-bind"}', true);
SELECT is(
  public.channel_forced_devices_manageable_scopes(),
  '{}'::text[],
  'allow override without org binding grants no channel_devices write scope'
);

SELECT set_config('request.headers', '{"capgkey":"pgtap-124-cd-expired"}', true);
SELECT is(
  public.channel_forced_devices_manageable_scopes(),
  '{}'::text[],
  'expired API key grants no channel_devices write scope'
);

-- Verify DELETE/UPDATE/INSERT policies wrap channel_forced_devices_manageable_scopes() in InitPlan scalar subquery.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'channel_devices'
      AND policyname = 'Allow RBAC channel_devices delete'
      AND qual LIKE '%SELECT %channel_forced_devices_manageable_scopes()%'
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'channel_devices'
      AND policyname = 'Allow RBAC channel_devices update'
      AND qual LIKE '%SELECT %channel_forced_devices_manageable_scopes()%'
      AND with_check LIKE '%SELECT %channel_forced_devices_manageable_scopes()%'
  )
  AND EXISTS (
    SELECT 1
    FROM pg_catalog.pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'channel_devices'
      AND policyname = 'Allow RBAC channel_devices insert'
      AND with_check LIKE '%SELECT %channel_forced_devices_manageable_scopes()%'
  ),
  'channel_devices write policies evaluate channel_forced_devices_manageable_scopes() via scalar InitPlan subquery'
);

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.headers', '', true);
SELECT set_config(
  'request.jwt.claims',
  json_build_object('sub', current_setting('tests.user_no_2fa'), 'role', 'authenticated')::text,
  true
);
SELECT ok(
  current_setting('tests.scope_2fa') = ANY(public.channel_forced_devices_manageable_scopes()),
  'bound user JWT includes ch-2fa scope while org enforcing_2fa is false'
);

RESET ROLE;
UPDATE public.orgs SET enforcing_2fa = true WHERE id = current_setting('tests.org_2fa')::uuid;
SET LOCAL ROLE authenticated;
SELECT is(
  public.channel_forced_devices_manageable_scopes(),
  '{}'::text[],
  'bound user JWT without 2FA loses scope once org enables enforcing_2fa'
);

RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at, secret)
VALUES (gen_random_uuid(), current_setting('tests.user_no_2fa')::uuid, 'totp', 'verified', now(), now(), 'pgtap-secret');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT ok(
  current_setting('tests.scope_2fa') = ANY(public.channel_forced_devices_manageable_scopes()),
  'bound user JWT with verified MFA retains ch-2fa scope when enforcing_2fa is true'
);

RESET ROLE;
SELECT * FROM finish();

ROLLBACK;
