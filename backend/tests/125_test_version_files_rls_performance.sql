-- Guards migration 20261230030000_optimize_version_files_rls.sql:
-- version_files SELECT RLS must probe app_versions via PK (not materialize all
-- readable_app_version_ids()), while preserving RBAC, API key, deleted-version,
-- and MFA semantics without exposing any new SECURITY DEFINER oracle.
BEGIN;

SELECT plan(18);

-- 1. Policy uses rbac_internal.is_app_version_in_readable_apps with statement-level app_versions_readable_app_ids() instead of readable_app_version_ids().
SELECT is(
  (
    SELECT qual NOT ILIKE '%readable_app_version_ids%'
      AND qual ILIKE '%is_app_version_in_readable_apps%'
      AND qual ILIKE '%app_versions_readable_app_ids%'
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'version_files'
      AND policyname = 'Allow select for auth, api keys (read+)'
  ),
  true,
  'version_files SELECT policy uses rbac_internal.is_app_version_in_readable_apps with statement-level app_versions_readable_app_ids()'
);

-- 2. readable_app_version_ids() stays intact and STABLE for compatibility.
SELECT is(
  (
    SELECT provolatile
    FROM pg_proc
    WHERE oid = 'public.readable_app_version_ids()'::regprocedure
  ),
  's'::"char",
  'readable_app_version_ids() remains present and STABLE'
);

-- Seed isolated fixtures for own app, sibling app in same org, and other org app.
INSERT INTO public.apps (app_id, name, icon_url, owner_org, user_id)
VALUES
  ('com.demo.vf-sibling', 'VF Sibling', 'https://example.com/icon.png', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', '6aa76066-55ef-4238-ade6-0b32334a4097')
ON CONFLICT (app_id) DO NOTHING;

CREATE TEMP TABLE vf_rls_fixtures (
  label text PRIMARY KEY,
  version_id bigint NOT NULL
);

WITH inserted_versions AS (
  INSERT INTO public.app_versions (app_id, owner_org, name, deleted)
  VALUES
    ('com.demo.app', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'vf-rls-active', false),
    ('com.demo.app', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'vf-rls-deleted', true),
    ('com.demo.vf-sibling', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'vf-rls-sibling', false),
    (
      (SELECT app_id FROM public.apps WHERE owner_org <> '046a36ac-e03c-4590-9257-bd6c9dba9ee8' ORDER BY app_id LIMIT 1),
      (SELECT owner_org FROM public.apps WHERE owner_org <> '046a36ac-e03c-4590-9257-bd6c9dba9ee8' ORDER BY app_id LIMIT 1),
      'vf-rls-other-org',
      false
    )
  RETURNING id, name
)
INSERT INTO vf_rls_fixtures (label, version_id)
SELECT name, id FROM inserted_versions;

WITH inserted_df AS (
  INSERT INTO public.delta_files (app_id, file_name, file_hash, s3_path, file_size, path_key, entry_key)
  VALUES (
    'com.demo.app',
    'vf-rls-entry.js',
    'vf-rls-hash',
    'orgs/046a36ac-e03c-4590-9257-bd6c9dba9ee8/apps/com.demo.app/vf-rls-entry.js',
    128,
    public.delta_path_key('orgs/046a36ac-e03c-4590-9257-bd6c9dba9ee8/apps/com.demo.app/vf-rls-entry.js'),
    public.delta_entry_key(
      'orgs/046a36ac-e03c-4590-9257-bd6c9dba9ee8/apps/com.demo.app/vf-rls-entry.js',
      'vf-rls-entry.js',
      'vf-rls-hash'
    )
  )
  RETURNING id
)
INSERT INTO public.version_files (app_version_id, file_ids)
SELECT f.version_id, ARRAY[(SELECT id FROM inserted_df)]::bigint[]
FROM vf_rls_fixtures AS f;

GRANT SELECT ON vf_rls_fixtures TO anon, authenticated;

-- API keys: org-scoped, app-scoped (com.demo.app only), expired role binding, and expired API key.
INSERT INTO public.apikeys (id, user_id, key, name, rbac_id, expires_at) VALUES
  (124001, '6aa76066-55ef-4238-ade6-0b32334a4097', 'vf-rls-org-key', 'vf org', '00000000-0000-4000-8000-000000012401', NULL),
  (124002, '6aa76066-55ef-4238-ade6-0b32334a4097', 'vf-rls-app-key', 'vf app', '00000000-0000-4000-8000-000000012402', NULL),
  (124003, '6aa76066-55ef-4238-ade6-0b32334a4097', 'vf-rls-exp-key', 'vf exp binding', '00000000-0000-4000-8000-000000012403', NULL),
  (124004, '6aa76066-55ef-4238-ade6-0b32334a4097', 'vf-rls-exp-apikey', 'vf exp key', '00000000-0000-4000-8000-000000012404', now() - interval '1 day');

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, expires_at)
SELECT
  'apikey',
  b.principal_id,
  (SELECT id FROM public.roles WHERE name = b.role_name),
  b.scope_type,
  '046a36ac-e03c-4590-9257-bd6c9dba9ee8',
  CASE WHEN b.scope_type = 'app' THEN (SELECT id FROM public.apps WHERE app_id = 'com.demo.app') END,
  '6aa76066-55ef-4238-ade6-0b32334a4097',
  b.expires_at
FROM (VALUES
  ('00000000-0000-4000-8000-000000012401'::uuid, 'org_admin', 'org', NULL::timestamptz),
  ('00000000-0000-4000-8000-000000012402'::uuid, 'app_reader', 'app', NULL::timestamptz),
  ('00000000-0000-4000-8000-000000012403'::uuid, 'org_admin', 'org', now() - interval '1 day'),
  ('00000000-0000-4000-8000-000000012404'::uuid, 'org_admin', 'org', NULL::timestamptz)
) AS b (principal_id, role_name, scope_type, expires_at);

-- 3-5. Authenticated owner: active visible, deleted visible, other org hidden.
SELECT tests.authenticate_as('test_user');

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  1::bigint,
  'authenticated org member reads active version_files row'
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-deleted')),
  1::bigint,
  'authenticated org member reads soft-deleted version_files row (matches prior semantics)'
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-other-org')),
  0::bigint,
  'authenticated org member cannot read another org version_files row'
);

-- 6. Authenticated version_manifest view query works for own version.
SELECT is(
  (SELECT count(*) FROM public.version_manifest WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  1::bigint,
  'authenticated org member reads version_manifest rows for own version'
);

SELECT tests.clear_authentication();

-- 7. Anonymous without API key cannot read any version_files row.
SET LOCAL ROLE anon;
SELECT set_config('request.headers', '{}', true);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  0::bigint,
  'anonymous caller without API key reads zero version_files rows'
);

-- 8-9. Org-scoped API key reads own org and not other org.
SELECT set_config('request.headers', '{"capgkey":"vf-rls-org-key"}', true);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  1::bigint,
  'org-scoped API key reads own org version_files row'
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-other-org')),
  0::bigint,
  'org-scoped API key cannot read another org version_files row'
);

-- 10-11. App-scoped API key reads only its bound app and not sibling apps in same org.
SELECT set_config('request.headers', '{"capgkey":"vf-rls-app-key"}', true);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  1::bigint,
  'app-scoped API key reads bound app version_files row'
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-sibling')),
  0::bigint,
  'app-scoped API key cannot read sibling app version_files row in same org'
);

-- 12-13. Expired role binding and expired API key both read nothing.
SELECT set_config('request.headers', '{"capgkey":"vf-rls-exp-key"}', true);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  0::bigint,
  'API key with expired role binding reads zero version_files rows'
);

SELECT set_config('request.headers', '{"capgkey":"vf-rls-exp-apikey"}', true);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  0::bigint,
  'expired API key (apikeys.expires_at in the past) reads zero version_files rows'
);

-- 14-16. Unfiltered / multi-row reads for an app-scoped API key return only its bound app rows.
SELECT set_config('request.headers', '{"capgkey":"vf-rls-app-key"}', true);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id IN (SELECT version_id FROM vf_rls_fixtures)),
  2::bigint,
  'multi-row version_files query for app-scoped API key returns only bound app rows (active + deleted)'
);

SELECT is(
  (SELECT count(*) FROM public.manifest WHERE file_name = 'vf-rls-entry.js'),
  2::bigint,
  'unfiltered-by-version manifest query for app-scoped API key returns only bound app rows'
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id IN (
    SELECT version_id FROM vf_rls_fixtures WHERE label IN ('vf-rls-sibling', 'vf-rls-other-org')
  )),
  0::bigint,
  'multi-version IN query for app-scoped API key excludes sibling and other-org rows'
);

RESET ROLE;

-- 17-18. MFA enforcement via restrictive "Prevent non 2FA access" policy on version_files (aal1 blocked, aal2 allowed).
SELECT tests.mark_email_otp_verified('test_user');

INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
VALUES (
  gen_random_uuid(),
  '6aa76066-55ef-4238-ade6-0b32334a4097',
  'VF Test TOTP',
  'totp'::auth.factor_type,
  'verified'::auth.factor_status,
  now(),
  now()
);

SELECT tests.authenticate_as('test_user');
SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', '6aa76066-55ef-4238-ade6-0b32334a4097',
    'role', 'authenticated',
    'aal', 'aal1'
  )::text,
  true
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  0::bigint,
  'MFA-enrolled authenticated user at aal1 cannot read version_files'
);

SELECT set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', '6aa76066-55ef-4238-ade6-0b32334a4097',
    'role', 'authenticated',
    'aal', 'aal2'
  )::text,
  true
);

SELECT is(
  (SELECT count(*) FROM public.version_files WHERE app_version_id = (SELECT version_id FROM vf_rls_fixtures WHERE label = 'vf-rls-active')),
  1::bigint,
  'MFA-enrolled authenticated user at aal2 reads own version_files row'
);

SELECT * FROM finish();

ROLLBACK;
