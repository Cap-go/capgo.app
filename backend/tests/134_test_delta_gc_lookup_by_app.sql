BEGIN;

SELECT plan(24);

-- delta_gc_unreferenced_paths_by_app must return the same paths as
-- delta_gc_unreferenced_paths: a path missed here is a live file sent to GC.

SELECT is(
  (SELECT count(*)::int FROM pg_catalog.pg_index i
   JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
   WHERE i.indrelid = 'public.delta_files'::regclass AND i.indisvalid
     AND c.relname IN ('delta_files_app_path_key_idx', 'delta_files_path_key_other_app_idx')),
  2,
  'both lookup indexes exist and are valid on small databases'
);
SELECT ok(
  NOT pg_catalog.has_function_privilege('anon', 'public.delta_gc_unreferenced_paths_by_app(text[])', 'EXECUTE')
  AND NOT pg_catalog.has_function_privilege('authenticated', 'public.delta_gc_unreferenced_paths_by_app(text[])', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.delta_gc_unreferenced_paths_by_app(text[])', 'EXECUTE'),
  'delta_gc_unreferenced_paths_by_app is executable only by service_role'
);

CREATE TEMP TABLE fx ON COMMIT DROP AS
SELECT '00000000-0000-4000-8000-000000134000'::uuid AS org, 'cus_pgtap_134'::text AS customer;
INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT customer, 'succeeded'::public.stripe_status, 'prod_LQIregjtNduh4q', now() + interval '1 day' FROM fx;
INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
SELECT org, '6aa76066-55ef-4238-ade6-0b32334a4097', 'pgtap-134', 'pgtap-134@example.com', customer FROM fx;
-- The first app id is a prefix of the second one.
INSERT INTO public.apps (app_id, owner_org, name, icon_url)
SELECT a, org, 'GC', '' FROM fx, unnest(ARRAY['com.pgtap.gc', 'com.pgtap.gc.pro', 'com.pgtap.other']) AS a;

INSERT INTO public.app_versions (id, app_id, owner_org, name, storage_provider, deleted, deleted_at, created_at, updated_at)
SELECT v.id, v.app, fx.org, 'pgtap-134-' || -v.id, 'r2', v.deleted_days IS NOT NULL, now() - make_interval(days => v.deleted_days), now() - interval '20 days', now() - interval '20 days'
FROM fx, (VALUES
  (-134001::bigint, 'com.pgtap.gc', NULL::int),
  (-134002, 'com.pgtap.gc', 2),
  (-134003, 'com.pgtap.gc', 15),
  (-134004, 'com.pgtap.gc.pro', NULL),
  (-134005, 'com.pgtap.other', NULL),
  (-134006, 'com.pgtap.other', 2)
) AS v (id, app, deleted_days);

-- name: the case; stored: the row's path ('' = compact row); ver: version using it.
CREATE TEMP TABLE cases (n int, name text, app text, stored text, ver bigint) ON COMMIT DROP;
INSERT INTO cases
SELECT c.n, c.name, c.app, replace(replace(c.stored, '{gc}', 'orgs/' || fx.org || '/apps/com.pgtap.gc/delta/'), '{org}', fx.org::text), c.ver
FROM fx, (VALUES
  (1, 'live', 'com.pgtap.gc', '{gc}live.js', -134001::bigint),
  (2, 'deleted 2 days ago', 'com.pgtap.gc', '{gc}recent.js', -134002),
  (3, 'deleted 15 days ago', 'com.pgtap.gc', '{gc}expired.js', -134003),
  (4, 'row without version', 'com.pgtap.gc', '{gc}unused.js', NULL),
  (5, 'used by another app', 'com.pgtap.other', '{gc}foreign-live.js', -134005),
  (6, 'used by another app deleted 2 days ago', 'com.pgtap.other', '{gc}foreign-recent.js', -134006),
  (7, 'unused row of another app', 'com.pgtap.other', '{gc}foreign-unused.js', NULL),
  (8, 'own row unused', 'com.pgtap.gc', '{gc}both.js', NULL),
  (9, 'same path used by another app', 'com.pgtap.other', '{gc}both.js', -134005),
  (10, 'escaped file name', 'com.pgtap.gc', '{gc}a%2Eb.js', -134001),
  (11, 'escaped app id, other app', 'com.pgtap.other', 'orgs/{org}/apps/com%2Epgtap%2Egc/delta/escaped-app.js', -134005),
  -- Raw segment 4 is the row's own app id, the decoded one is com.pgtap.gc.
  (12, 'escaped slashes, other app', 'com.pgtap.other', 'orgs/{org}/apps%2Fcom.pgtap.gc%2Fdelta/com.pgtap.other/shifted.js', -134005),
  (13, 'malformed path', 'com.pgtap.gc', 'no-slash-at-all', -134001),
  (14, 'app id that extends another', 'com.pgtap.gc.pro', 'orgs/{org}/apps/com.pgtap.gc.pro/delta/live.pro.js', -134004),
  (15, 'invalid escape', 'com.pgtap.gc', '{gc}bad%ZZ%2Ename.js', -134001)
) AS c (n, name, app, stored, ver);
INSERT INTO public.delta_files (id, app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)
SELECT -134100 - n, app, stored, 'f', 'h' || n, 1, public.delta_path_key(stored), public.delta_entry_key(stored, 'f', 'h' || n) FROM cases;

-- Compact rows, one with an escaped name.
INSERT INTO public.delta_files (id, app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key, path_org, path_sha)
SELECT -134200 - n, 'com.pgtap.gc', '', name, 'h', 1, public.delta_path_key(p), public.delta_entry_key(p, name, 'h'), fx.org, decode(repeat('ab', 32), 'hex')
FROM fx, (VALUES (1, 'compact.js'), (2, 'icon%402x.png')) AS c (n, name),
LATERAL (SELECT 'orgs/' || fx.org || '/apps/com.pgtap.gc/delta/' || repeat('ab', 32) || '_' || name AS p) AS x;

INSERT INTO public.version_files (app_version_id, file_ids)
SELECT ver, array_agg(id) FROM (
  SELECT ver, -134100 - n AS id FROM cases WHERE ver IS NOT NULL
  UNION ALL SELECT -134001, unnest(ARRAY[-134201, -134202])
) AS r GROUP BY ver;

-- Listed spellings: {gc} is com.pgtap.gc's delta prefix.
CREATE TEMP TABLE listed (path text, kept boolean) ON COMMIT DROP;
INSERT INTO listed
SELECT replace(replace(l.path, '{gc}', 'orgs/' || fx.org || '/apps/com.pgtap.gc/delta/'), '{org}', fx.org::text), l.kept
FROM fx, (VALUES
  ('{gc}live.js', true),
  ('{gc}recent.js', true),
  ('{gc}expired.js', false),
  ('{gc}unused.js', false),
  ('{gc}foreign-live.js', true),
  ('{gc}foreign-recent.js', true),
  ('{gc}foreign-unused.js', false),
  ('{gc}both.js', true),
  ('{gc}a.b.js', true),
  ('{gc}a%2eb.js', true),
  ('{gc}a%252Eb.js', true),
  ('{gc}escaped-app.js', true),
  ('orgs/{org}/apps/com%2epgtap.gc/delta/escaped-app.js', true),
  ('orgs/{org}/apps/com%2epgtap.gc/delta/live.js', true),
  ('{gc}com.pgtap.other/shifted.js', true),
  ('no-slash-at-all', true),
  ('no-slash-missing', false),
  ('', false),
  ('orgs//apps//delta/', false),
  ('orgs/{org}/apps/com.pgtap.gc.pro/delta/live.pro.js', true),
  ('{gc}live.pro.js', false),
  ('orgs/{org}/apps/com.pgtap.gc.pro/delta/live.js', false),
  ('orgs/{org}/apps/com.pgtap/delta/live.js', false),
  ('{gc}bad%ZZ.name.js', true),
  ('{gc}bad%ZZname.js', false),
  ('{gc}' || repeat('ab', 32) || '_compact.js', true),
  ('{gc}' || repeat('ab', 32) || '_icon@2x.png', true),
  ('{gc}' || repeat('ab', 32) || '_icon%402x.png', true),
  ('{gc}missing.js', false)
) AS l (path, kept);

CREATE FUNCTION pg_temp.sorted(p text[]) RETURNS text[] LANGUAGE sql SET search_path = '' AS
$$ SELECT coalesce(array_agg(x ORDER BY x COLLATE "C"), '{}') FROM unnest(p) AS x $$;
CREATE FUNCTION pg_temp.mixed_page() RETURNS text[] LANGUAGE sql SET search_path = '' AS
$$ SELECT array_agg(path) FROM pg_temp.listed $$;
CREATE FUNCTION pg_temp.deletable() RETURNS text[] LANGUAGE sql SET search_path = '' AS
$$ SELECT pg_temp.sorted(array_agg(path)) FROM pg_temp.listed WHERE NOT kept $$;
CREATE FUNCTION pg_temp.wrong_alone() RETURNS text[] LANGUAGE sql SET search_path = '' AS
$$ SELECT pg_temp.sorted(array_agg(path)) FROM pg_temp.listed
   WHERE (cardinality(public.delta_gc_unreferenced_paths_by_app(ARRAY[path])) = 0) IS DISTINCT FROM kept $$;

SELECT is(pg_temp.sorted(public.delta_gc_unreferenced_paths(pg_temp.mixed_page())), pg_temp.deletable(), 'original lookup: mixed page');
SELECT is(pg_temp.sorted(public.delta_gc_unreferenced_paths_by_app(pg_temp.mixed_page())), pg_temp.deletable(), 'lookup by app: mixed page of several apps');
SELECT is(pg_temp.wrong_alone(), '{}'::text[], 'lookup by app: every path alone');
SELECT is(public.delta_gc_unreferenced_paths_by_app('{}'::text[]), '{}'::text[], 'empty page');
SELECT is(public.delta_gc_unreferenced_paths_by_app(NULL::text[]), '{}'::text[], 'NULL page');
SELECT is(
  public.delta_gc_unreferenced_paths_by_app(ARRAY[NULL, 'x', 'x']::text[]),
  public.delta_gc_unreferenced_paths(ARRAY[NULL, 'x', 'x']::text[]),
  'NULL and repeated paths'
);

-- More than 32 surviving rows take the batched GIN branch.
INSERT INTO public.delta_files (id, app_id, s3_path, file_name, file_hash, file_size, path_key, entry_key)
SELECT -134300 - g, CASE WHEN g % 2 = 0 THEN 'com.pgtap.gc' ELSE 'com.pgtap.other' END, p, 'f', 'h', 1, public.delta_path_key(p), public.delta_entry_key(p, 'f', 'h')
FROM fx, generate_series(1, 80) AS g, LATERAL (SELECT 'orgs/' || fx.org || '/apps/com.pgtap.gc/delta/many-' || g || '.js' AS p) AS x;
UPDATE public.version_files SET file_ids = file_ids || ARRAY(SELECT (-134300 - g)::bigint FROM generate_series(1, 60) AS g) WHERE app_version_id = -134006;
CREATE FUNCTION pg_temp.many_page() RETURNS text[] LANGUAGE sql SET search_path = '' AS
$$ SELECT array_agg('orgs/' || fx.org || '/apps/com.pgtap.gc/delta/many-' || g || '.js') FROM pg_temp.fx, generate_series(1, 100) AS g $$;
SELECT is(cardinality(public.delta_gc_unreferenced_paths_by_app(pg_temp.many_page())), 40, 'batched branch keeps the 60 used files');
SELECT is(
  pg_temp.sorted(public.delta_gc_unreferenced_paths_by_app(pg_temp.many_page())),
  pg_temp.sorted(public.delta_gc_unreferenced_paths(pg_temp.many_page())),
  'batched branch: same paths as the original'
);

-- Deletes stay authorized by the lookup over all apps.
INSERT INTO private.settings (name, value) VALUES ('CAPGO_DELTA_STORAGE_GC_ENABLED', 'true')
ON CONFLICT (name) DO UPDATE SET value = 'true';
CREATE FUNCTION pg_temp.gc_path(p text) RETURNS text LANGUAGE sql SET search_path = '' AS
$$ SELECT 'orgs/' || org || '/apps/com.pgtap.gc/delta/' || p FROM pg_temp.fx $$;

-- A reference added after the page was read.
SELECT is(
  public.delta_gc_unreferenced_paths_by_app(ARRAY[pg_temp.gc_path('unused.js')]),
  ARRAY[pg_temp.gc_path('unused.js')],
  'an unused file is a candidate'
);
UPDATE public.version_files SET file_ids = file_ids || -134104::bigint WHERE app_version_id = -134005;
SELECT is(
  public.delta_gc_begin_delete('com.pgtap.gc', ARRAY[pg_temp.gc_path('unused.js')]),
  '{}'::text[],
  'begin_delete refuses a candidate that another app used since the page was read'
);

-- A candidate list that is wrong for every path must not delete a used file.
CREATE FUNCTION pg_temp.original_def() RETURNS text LANGUAGE sql SET search_path = '' AS
$$ SELECT pg_get_functiondef('public.delta_gc_unreferenced_paths_by_app(text[])'::regprocedure) $$;
CREATE TEMP TABLE saved ON COMMIT DROP AS SELECT pg_temp.original_def() AS def;
CREATE OR REPLACE FUNCTION public.delta_gc_unreferenced_paths_by_app(p_paths text[]) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path TO '' SET enable_mergejoin TO 'off' AS $$ BEGIN RETURN p_paths; END; $$;
SELECT is(
  public.delta_gc_begin_delete('com.pgtap.gc', ARRAY[pg_temp.gc_path('live.js'), pg_temp.gc_path('foreign-live.js'), pg_temp.gc_path('both.js')]),
  '{}'::text[],
  'begin_delete does not depend on the lookup by app'
);
INSERT INTO public.delta_gc_orphan_prefixes (prefix, app_id, org)
SELECT 'orgs/00000000-0000-4000-8000-000000134999/apps/com.pgtap.gc/delta/', 'com.pgtap.gc', '00000000-0000-4000-8000-000000134999';
SELECT is(
  public.delta_gc_begin_orphan_delete(
    'orgs/00000000-0000-4000-8000-000000134999/apps/com.pgtap.gc/delta/', ARRAY[pg_temp.gc_path('foreign-live.js')]),
  '{}'::text[],
  'begin_orphan_delete does not depend on the lookup by app'
);
INSERT INTO public.delta_gc_unsettled_deletes (path, app_id, recorded_at)
VALUES (pg_temp.gc_path('foreign-live.js'), 'com.pgtap.gc', '-infinity');
SELECT is(
  (SELECT referenced FROM public.delta_gc_claim_unsettled(1000) WHERE path = pg_temp.gc_path('foreign-live.js')),
  true,
  'claim_unsettled does not depend on the lookup by app'
);
DO $$ BEGIN EXECUTE (SELECT def FROM saved); END $$;
SELECT is(pg_temp.original_def(), (SELECT def FROM saved), 'lookup by app restored');

-- Rollout: same answers while one or both indexes are missing.
-- (deleting unused.js's reference first keeps the expected list unchanged)
UPDATE public.version_files SET file_ids = array_remove(file_ids, -134104::bigint) WHERE app_version_id = -134005;
SELECT is(pg_temp.sorted(public.delta_gc_unreferenced_paths_by_app(pg_temp.mixed_page())), pg_temp.deletable(), 'both indexes valid');
DROP INDEX public.delta_files_app_path_key_idx;
SELECT is(pg_temp.sorted(public.delta_gc_unreferenced_paths_by_app(pg_temp.mixed_page())), pg_temp.deletable(), 'app index missing');
CREATE INDEX delta_files_app_path_key_idx ON public.delta_files USING btree (app_id, path_key) INCLUDE (id);
DROP INDEX public.delta_files_path_key_other_app_idx;
SELECT is(pg_temp.sorted(public.delta_gc_unreferenced_paths_by_app(pg_temp.mixed_page())), pg_temp.deletable(), 'other-app index missing');
SELECT is(pg_temp.wrong_alone(), '{}'::text[], 'other-app index missing: every path alone');
DROP INDEX public.delta_files_app_path_key_idx;
SELECT is(pg_temp.sorted(public.delta_gc_unreferenced_paths_by_app(pg_temp.mixed_page())), pg_temp.deletable(), 'both indexes missing');

-- While an index is missing the original function answers.
CREATE OR REPLACE FUNCTION public.delta_gc_unreferenced_paths(p_paths text[]) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path TO '' SET enable_mergejoin TO 'off' AS $$ BEGIN RETURN ARRAY['original']; END; $$;
SELECT is(public.delta_gc_unreferenced_paths_by_app(ARRAY['x']), ARRAY['original'], 'missing indexes use the original lookup');
CREATE INDEX delta_files_app_path_key_idx ON public.delta_files USING btree (app_id, path_key) INCLUDE (id);
SELECT is(public.delta_gc_unreferenced_paths_by_app(ARRAY['x']), ARRAY['original'], 'one missing index uses the original lookup');
CREATE INDEX delta_files_path_key_other_app_idx ON public.delta_files USING btree (path_key) INCLUDE (id, app_id)
WHERE (path_sha IS NULL AND (split_part(s3_path, '/', 4) <> app_id OR strpos(s3_path, '%') > 0));
SELECT is(public.delta_gc_unreferenced_paths_by_app(ARRAY['x']), ARRAY['x'], 'both indexes back: lookup by app');

SELECT * FROM finish();
ROLLBACK;
