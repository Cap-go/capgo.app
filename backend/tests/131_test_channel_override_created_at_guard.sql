-- Clients cannot choose or change channel_permission_overrides.created_at.
BEGIN;

SELECT plan(16);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('override_date_admin', 'override_date_admin@test.local');
SELECT tests.create_supabase_user('override_date_member', 'override_date_member@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (tests.get_supabase_uid('override_date_admin'), 'override_date_admin@test.local', NOW(), NOW()),
  (tests.get_supabase_uid('override_date_member'), 'override_date_member@test.local', NOW(), NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES (
  '12700000-0000-4000-8000-000000000127',
  tests.get_supabase_uid('override_date_admin'),
  'Override date org',
  'override-date@test.local'
);

INSERT INTO public.role_bindings (
  principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid(fixture.identifier),
  roles.id,
  public.rbac_scope_org(),
  '12700000-0000-4000-8000-000000000127'::uuid,
  tests.get_supabase_uid('override_date_admin'),
  'pgTAP override date',
  true
FROM (
  VALUES
    ('override_date_admin', public.rbac_role_org_super_admin()),
    ('override_date_member', public.rbac_role_org_member())
) AS fixture(identifier, role_name)
INNER JOIN public.roles
  ON roles.name = fixture.role_name
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.override.date',
  '',
  tests.get_supabase_uid('override_date_admin'),
  'Override date app',
  '12700000-0000-4000-8000-000000000127'
);

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES (
  1270001,
  'override-date-channel',
  'com.test.override.date',
  '12700000-0000-4000-8000-000000000127',
  tests.get_supabase_uid('override_date_admin')
);

-- An old override, saved by the backend with an explicit date.
INSERT INTO public.channel_permission_overrides (
  principal_type, principal_id, channel_id, permission_key, is_allowed, created_at
)
VALUES (
  public.rbac_principal_user(),
  tests.get_supabase_uid('override_date_member'),
  1270001,
  public.rbac_perm_channel_update_settings(),
  true,
  '2019-01-01T00:00:00Z'
);

CREATE FUNCTION pg_temp.override_state(p_permission_key text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT pg_catalog.format(
    '%s %s',
    CASE WHEN is_allowed THEN 'allow' ELSE 'deny' END,
    CASE created_at
      WHEN pg_catalog.now() THEN 'now'
      WHEN '2019-01-01T00:00:00Z'::timestamptz THEN '2019'
      ELSE created_at::text
    END
  )
  FROM public.channel_permission_overrides
  WHERE channel_id = 1270001
    AND permission_key = p_permission_key
$$;

SELECT is(
  pg_temp.override_state(public.rbac_perm_channel_update_settings()),
  'allow 2019',
  'the service role can set created_at on insert'
);

SELECT tests.authenticate_as('override_date_admin');

SELECT lives_ok(
  $$
    INSERT INTO public.channel_permission_overrides (
      principal_type, principal_id, channel_id, permission_key, is_allowed, created_at
    )
    VALUES
      (public.rbac_principal_user(), tests.get_supabase_uid('override_date_member'), 1270001, public.rbac_perm_channel_read_history(), true, now() + interval '1 day'),
      (public.rbac_principal_user(), tests.get_supabase_uid('override_date_member'), 1270001, public.rbac_perm_channel_promote_bundle(), true, '2020-01-01T00:00:00Z')
  $$,
  'an app admin can insert overrides that carry a created_at'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_read_history()), 'allow now', 'insert replaces a future created_at');
SELECT is(pg_temp.override_state(public.rbac_perm_channel_promote_bundle()), 'allow now', 'insert replaces a past created_at');

SELECT lives_ok(
  $$
    INSERT INTO public.channel_permission_overrides (
      principal_type, principal_id, channel_id, permission_key, is_allowed
    )
    VALUES (public.rbac_principal_user(), tests.get_supabase_uid('override_date_member'), 1270001, public.rbac_perm_channel_rollback_bundle(), false)
  $$,
  'an app admin can insert an override without created_at'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_rollback_bundle()), 'deny now', 'insert without created_at uses the current date');

SELECT lives_ok(
  $$
    UPDATE public.channel_permission_overrides
    SET created_at = now() - interval '1 hour'
    WHERE channel_id = 1270001
      AND permission_key = public.rbac_perm_channel_update_settings()
  $$,
  'an update of created_at does not fail'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_update_settings()), 'allow 2019', 'update cannot change created_at');

SELECT lives_ok(
  $$
    UPDATE public.channel_permission_overrides
    SET is_allowed = false, created_at = now()
    WHERE channel_id = 1270001
      AND permission_key = public.rbac_perm_channel_update_settings()
  $$,
  'an app admin can update an override with created_at in the payload'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_update_settings()), 'deny 2019', 'update saves is_allowed and keeps created_at');

SELECT lives_ok(
  $$
    INSERT INTO public.channel_permission_overrides AS overrides (
      principal_type, principal_id, channel_id, permission_key, is_allowed, created_at
    )
    VALUES (public.rbac_principal_user(), tests.get_supabase_uid('override_date_member'), 1270001, public.rbac_perm_channel_update_settings(), true, now() - interval '1 hour')
    ON CONFLICT (principal_type, principal_id, channel_id, permission_key)
    DO UPDATE SET is_allowed = EXCLUDED.is_allowed, created_at = EXCLUDED.created_at
  $$,
  'an app admin can upsert an override with created_at in the payload'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_update_settings()), 'allow 2019', 'upsert saves is_allowed and keeps created_at');

-- The console sends this one.
SELECT lives_ok(
  $$
    INSERT INTO public.channel_permission_overrides (
      principal_type, principal_id, channel_id, permission_key, is_allowed
    )
    VALUES (public.rbac_principal_user(), tests.get_supabase_uid('override_date_member'), 1270001, public.rbac_perm_channel_update_settings(), false)
    ON CONFLICT (principal_type, principal_id, channel_id, permission_key)
    DO UPDATE SET is_allowed = EXCLUDED.is_allowed
  $$,
  'an app admin can upsert an override without created_at'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_update_settings()), 'deny 2019', 'upsert without created_at keeps the first date');

-- authenticate_as_service_role leaves request.jwt.claim.role of the last user.
SELECT tests.clear_authentication();
SELECT tests.authenticate_as_service_role();

SELECT lives_ok(
  $$
    UPDATE public.channel_permission_overrides
    SET created_at = now()
    WHERE channel_id = 1270001
      AND permission_key = public.rbac_perm_channel_update_settings()
  $$,
  'the service role can update created_at'
);
SELECT is(pg_temp.override_state(public.rbac_perm_channel_update_settings()), 'deny now', 'the service role update of created_at is saved');

SELECT tests.clear_authentication();

SELECT * FROM finish();

ROLLBACK;
