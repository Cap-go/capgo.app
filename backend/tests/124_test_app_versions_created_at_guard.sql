-- app_versions.created_at is immutable for anon, authenticated, and API-key clients.
BEGIN;

CREATE OR REPLACE FUNCTION tests.guard_probe_update_app_version_created_at(
  p_id bigint,
  p_created_at timestamptz
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
BEGIN
  UPDATE public.app_versions SET created_at = p_created_at WHERE id = p_id;
END;
$$;

REVOKE ALL ON FUNCTION tests.guard_probe_update_app_version_created_at(bigint, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tests.guard_probe_update_app_version_created_at(bigint, timestamptz) TO authenticated;

SELECT plan(33);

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

SELECT tests.authenticate_as('app_versions_created_at_guard_uploader');
SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', tests.get_supabase_uid('app_versions_created_at_guard_uploader')::text,
    'role', 'authenticated'
  )::text,
  true
);
SET LOCAL ROLE authenticated;

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2020-01-01 00:00:00+00'
    WHERE id = 74007401
  $$,
  'authenticated uploader client backdate attempt does not error'
);

SELECT tests.clear_authentication();
SELECT set_config(
  'request.jwt.claims',
  '{"role":"anon"}',
  true
);
SELECT set_config(
  'request.headers',
  '{"capgkey":"app-versions-created-at-upload-key"}',
  true
);
SET LOCAL ROLE anon;

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2020-01-01 00:00:00+00'
    WHERE id = 74007401
  $$,
  'API key uploader client backdate attempt does not error'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-06-01 12:00:00+00',
  'client backdate attempts keep the existing created_at'
);

SELECT set_config(
  'request.jwt.claims',
  '{"role":"anon"}',
  true
);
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
  'created_at unchanged after comment update'
);

SELECT set_config(
  'request.jwt.claims',
  '{"role":"anon"}',
  true
);
SELECT set_config(
  'request.headers',
  '{"capgkey":"app-versions-created-at-upload-key"}',
  true
);
SET LOCAL ROLE anon;

SELECT lives_ok(
  $$
    INSERT INTO public.app_versions (
      app_id,
      name,
      owner_org,
      user_id,
      created_at
    )
    VALUES (
      'com.test.appversions.createdat.guard',
      '1.0.1-client-insert-guard',
      '74000000-0000-4000-8000-000000000074'::uuid,
      tests.get_supabase_uid('app_versions_created_at_guard_owner'),
      TIMESTAMPTZ '2099-01-01 00:00:00+00'
    )
  $$,
  'client insert with future created_at succeeds'
);

SELECT cmp_ok(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.1-client-insert-guard'
  ),
  '>=',
  pg_catalog.now() - interval '2 minutes',
  'client insert with future chosen value is not backdated'
);

SELECT cmp_ok(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.1-client-insert-guard'
  ),
  '<=',
  pg_catalog.now() + interval '1 minute',
  'client insert with future chosen value is not stored in the future'
);

SELECT lives_ok(
  $$
    INSERT INTO public.app_versions (
      app_id,
      name,
      owner_org,
      user_id,
      created_at
    )
    VALUES (
      'com.test.appversions.createdat.guard',
      '1.0.1-past-client-insert-guard',
      '74000000-0000-4000-8000-000000000074'::uuid,
      tests.get_supabase_uid('app_versions_created_at_guard_owner'),
      TIMESTAMPTZ '2010-01-01 00:00:00+00'
    )
  $$,
  'client insert with past created_at succeeds'
);

SELECT cmp_ok(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.1-past-client-insert-guard'
  ),
  '>=',
  pg_catalog.now() - interval '2 minutes',
  'client insert with past chosen value is not backdated'
);

SELECT cmp_ok(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.1-past-client-insert-guard'
  ),
  '<=',
  pg_catalog.now() + interval '1 minute',
  'client insert with past chosen value is not stored in the future'
);

SELECT lives_ok(
  $$
    INSERT INTO public.app_versions (
      app_id,
      name,
      owner_org,
      user_id,
      created_at
    )
    VALUES (
      'com.test.appversions.createdat.guard',
      '1.0.1-null-client-insert-guard',
      '74000000-0000-4000-8000-000000000074'::uuid,
      tests.get_supabase_uid('app_versions_created_at_guard_owner'),
      NULL
    )
  $$,
  'client insert with null created_at succeeds'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.1-null-client-insert-guard'
  ),
  pg_catalog.now(),
  'client insert with null created_at stores the transaction timestamp'
);

SELECT lives_ok(
  $$
    INSERT INTO public.app_versions (
      app_id,
      name,
      owner_org,
      user_id,
      created_at
    )
    VALUES (
      'com.test.appversions.createdat.guard',
      '1.0.2-client-upsert-guard',
      '74000000-0000-4000-8000-000000000074'::uuid,
      tests.get_supabase_uid('app_versions_created_at_guard_owner'),
      TIMESTAMPTZ '2099-06-01 00:00:00+00'
    )
    ON CONFLICT (name, app_id) DO UPDATE
    SET comment = 'upsert touch'
  $$,
  'client upsert insert path with chosen created_at succeeds'
);

SELECT cmp_ok(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.2-client-upsert-guard'
  ),
  '>=',
  pg_catalog.now() - interval '2 minutes',
  'client upsert insert branch created_at is not backdated'
);

SELECT cmp_ok(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.2-client-upsert-guard'
  ),
  '<=',
  pg_catalog.now() + interval '1 minute',
  'client upsert insert branch created_at is not in the future'
);

SELECT set_config(
  'request.jwt.claims',
  '{"role":"anon"}',
  true
);
SELECT set_config(
  'request.headers',
  '{"capgkey":"app-versions-created-at-upload-key"}',
  true
);
SET LOCAL ROLE anon;

SELECT lives_ok(
  $$
    INSERT INTO public.app_versions (
      app_id,
      name,
      owner_org,
      user_id,
      created_at,
      comment
    )
    VALUES (
      'com.test.appversions.createdat.guard',
      '1.0.0-created-at-guard',
      '74000000-0000-4000-8000-000000000074'::uuid,
      tests.get_supabase_uid('app_versions_created_at_guard_owner'),
      TIMESTAMPTZ '2020-01-01 00:00:00+00',
      'upsert conflict touch'
    )
    ON CONFLICT (name, app_id) DO UPDATE
    SET
      comment = EXCLUDED.comment,
      created_at = EXCLUDED.created_at
  $$,
  'client upsert conflict update with backdated created_at succeeds'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-06-01 12:00:00+00',
  'client upsert conflict update keeps existing created_at'
);

SELECT is(
  (
    SELECT comment
    FROM public.app_versions
    WHERE id = 74007401
  ),
  'upsert conflict touch',
  'client upsert conflict still updates allowed columns'
);

RESET ROLE;
SELECT tests.authenticate_as_service_role();
SET LOCAL ROLE service_role;
SELECT set_config(
  'request.jwt.claims',
  '{"role":"service_role"}',
  true
);

UPDATE public.app_versions
SET created_at = TIMESTAMPTZ '2026-06-01 12:00:00.123456+00'
WHERE id = 74007401;

SELECT set_config(
  'request.jwt.claims',
  json_build_object(
    'sub', tests.get_supabase_uid('app_versions_created_at_guard_uploader')::text,
    'role', 'authenticated'
  )::text,
  true
);
SET LOCAL ROLE authenticated;

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2026-06-01 12:00:00.123+00'
    WHERE id = 74007401
  $$,
  'lower-precision client created_at rewrite is ignored without error'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-06-01 12:00:00.123456+00',
  'client created_at change is not persisted on update'
);

SELECT throws_ok(
  $$
    UPDATE public.app_versions
    SET created_at = NULL
    WHERE id = 74007401
  $$,
  '42501',
  'APP_VERSION_CREATED_AT_CLIENT_WRITE_DENIED',
  'client cannot null out created_at'
);

SELECT lives_ok(
  $$
    SELECT tests.guard_probe_update_app_version_created_at(
      74007401,
      TIMESTAMPTZ '2019-01-01 00:00:00+00'
    )
  $$,
  'security definer wrapper update in client context does not error'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-06-01 12:00:00.123456+00',
  'security definer wrapper does not persist client created_at changes'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.role', '', true);
SELECT set_config('role', 'none', true);

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2026-03-01 00:00:00+00'
    WHERE id = 74007401
  $$,
  'internal session_user fallback without JWT can adjust created_at'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-03-01 00:00:00+00',
  'session_user fallback persists created_at changes'
);

SELECT lives_ok(
  $$
    INSERT INTO public.app_versions (
      app_id,
      name,
      owner_org,
      user_id,
      created_at
    )
    VALUES (
      'com.test.appversions.createdat.guard',
      '1.0.3-internal-past-insert-guard',
      '74000000-0000-4000-8000-000000000074'::uuid,
      tests.get_supabase_uid('app_versions_created_at_guard_owner'),
      TIMESTAMPTZ '2026-02-01 03:04:05.678901+00'
    )
  $$,
  'internal session_user fallback without JWT can insert a past created_at'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE app_id = 'com.test.appversions.createdat.guard'
      AND name = '1.0.3-internal-past-insert-guard'
  ),
  TIMESTAMPTZ '2026-02-01 03:04:05.678901+00',
  'session_user fallback insert preserves the exact past created_at'
);

RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.role', '', true);
SET LOCAL ROLE postgres;

SELECT lives_ok(
  $$
    UPDATE public.app_versions
    SET created_at = TIMESTAMPTZ '2026-04-01 00:00:00+00'
    WHERE id = 74007401
  $$,
  'internal postgres role session can adjust created_at'
);

SELECT is(
  (
    SELECT created_at
    FROM public.app_versions
    WHERE id = 74007401
  ),
  TIMESTAMPTZ '2026-04-01 00:00:00+00',
  'postgres role created_at change is persisted'
);

RESET ROLE;
SELECT tests.authenticate_as_service_role();
SET LOCAL ROLE service_role;
SELECT set_config(
  'request.jwt.claims',
  '{"role":"service_role"}',
  true
);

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