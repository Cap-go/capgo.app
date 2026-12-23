-- app_versions.created_at is immutable for anon, authenticated, and API-key clients.
BEGIN;

SELECT plan(7);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user(
  'app_versions_created_at_guard_owner',
  'app_versions_created_at_guard_owner@test.local'
);
SELECT tests.create_supabase_user(
  'app_versions_created_at_guard_uploader',
  'app_versions_created_at_guard_uploader@test.local'
);

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (
    tests.get_supabase_uid('app_versions_created_at_guard_owner'),
    'app_versions_created_at_guard_owner@test.local',
    NOW(),
    NOW()
  ),
  (
    tests.get_supabase_uid('app_versions_created_at_guard_uploader'),
    'app_versions_created_at_guard_uploader@test.local',
    NOW(),
    NOW()
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES (
  '74000000-0000-4000-8000-000000000074',
  tests.get_supabase_uid('app_versions_created_at_guard_owner'),
  'App versions created_at guard org',
  'app-versions-created-at-guard@test.local'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.appversions.createdat.guard',
  '',
  tests.get_supabase_uid('app_versions_created_at_guard_owner'),
  'App versions created_at guard app',
  '74000000-0000-4000-8000-000000000074'
)
ON CONFLICT (app_id) DO NOTHING;

SELECT tests.create_v2_apikey(
  74001,
  tests.get_supabase_uid('app_versions_created_at_guard_owner'),
  'app-versions-created-at-upload-key',
  'app-versions-created-at-upload-key',
  '74000000-0000-4000-8000-000000000074'::uuid,
  public.rbac_role_apikey_org_reader(),
  'com.test.appversions.createdat.guard',
  public.rbac_role_app_uploader()
);

INSERT INTO public.app_versions (
  id,
  app_id,
  name,
  owner_org,
  user_id,
  storage_provider,
  comment,
  created_at
)
VALUES (
  74007401,
  'com.test.appversions.createdat.guard',
  '1.0.0-created-at-guard',
  '74000000-0000-4000-8000-000000000074'::uuid,
  tests.get_supabase_uid('app_versions_created_at_guard_owner'),
  'r2-direct',
  'initial',
  TIMESTAMPTZ '2026-06-01 12:00:00+00'
)
ON CONFLICT (id) DO UPDATE
SET
  comment = EXCLUDED.comment,
  created_at = EXCLUDED.created_at;

SELECT tests.authenticate_as('app_versions_created_at_guard_uploader');

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('app_versions_created_at_guard_uploader'),
  roles.id,
  public.rbac_scope_app(),
  '74000000-0000-4000-8000-000000000074'::uuid,
  apps.id,
  tests.get_supabase_uid('app_versions_created_at_guard_owner'),
  'pgTAP app_versions created_at guard uploader',
  true
FROM public.roles
JOIN public.apps ON apps.app_id = 'com.test.appversions.createdat.guard'
WHERE roles.name = public.rbac_role_app_uploader()
ON CONFLICT DO NOTHING;

SELECT throws_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2020-01-01 00:00:00+00'
    WHERE id = 74007401
  $$,
  '42501',
  'APP_VERSION_CREATED_AT_CLIENT_WRITE_DENIED',
  'authenticated uploader cannot backdate created_at'
);

SELECT set_config('request.jwt.claim.role', 'anon', true);
SELECT set_config(
  'request.headers',
  '{"capgkey":"app-versions-created-at-upload-key"}',
  true
);
SET LOCAL ROLE anon;

SELECT throws_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2020-01-01 00:00:00+00'
    WHERE id = 74007401
  $$,
  '42501',
  'APP_VERSION_CREATED_AT_CLIENT_WRITE_DENIED',
  'API key uploader cannot backdate created_at'
);

RESET ROLE;
SELECT tests.clear_authentication();
SELECT set_config('request.headers', '{}', true);

SELECT set_config('request.jwt.claim.role', 'anon', true);
SELECT set_config(
  'request.headers',
  '{"capgkey":"app-versions-created-at-upload-key"}',
  true
);
SET LOCAL ROLE anon;

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET comment = 'updated by uploader key'
    WHERE id = 74007401
  $$,
  'API key uploader can still update allowed bundle columns'
);

SELECT is(
  (
    SELECT comment
    FROM public.app_versions
    WHERE id = 74007401
  ),
  'updated by uploader key',
  'allowed column update is persisted'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-06-01 12:00:00+00',
  'created_at unchanged after rejected backdate and comment update'
);

RESET ROLE;
SELECT tests.authenticate_as_service_role();
SET LOCAL ROLE service_role;
SET LOCAL "request.jwt.claim.role" = 'service_role';

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2026-05-15 08:30:00+00'
    WHERE id = 74007401
  $$,
  'service_role can adjust created_at'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-05-15 08:30:00+00',
  'service_role created_at change is persisted'
);

SELECT * FROM finish();

ROLLBACK;