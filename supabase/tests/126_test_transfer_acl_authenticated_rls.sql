-- Post-transfer, former-org members cannot write overrides or bindings via RLS.
BEGIN;

SELECT plan(6);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('transfer_rls_admin', 'transfer_rls_admin@test.local');
SELECT tests.create_supabase_user('transfer_rls_member', 'transfer_rls_member@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES
  (tests.get_supabase_uid('transfer_rls_admin'), 'transfer_rls_admin@test.local', NOW(), NOW()),
  (tests.get_supabase_uid('transfer_rls_member'), 'transfer_rls_member@test.local', NOW(), NOW())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES
  (
    '12600000-0000-4000-8000-000000000124',
    tests.get_supabase_uid('transfer_rls_admin'),
    'Transfer RLS source org',
    'transfer-rls-source@test.local'
  ),
  (
    '12600000-0000-4000-8000-000000000125',
    tests.get_supabase_uid('transfer_rls_admin'),
    'Transfer RLS destination org',
    'transfer-rls-dest@test.local'
  )
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('transfer_rls_admin'),
  roles.id,
  public.rbac_scope_org(),
  orgs.id,
  tests.get_supabase_uid('transfer_rls_admin'),
  'pgTAP transfer RLS admin',
  true
FROM public.roles
CROSS JOIN (
  VALUES
    ('12600000-0000-4000-8000-000000000124'::uuid),
    ('12600000-0000-4000-8000-000000000125'::uuid)
) AS orgs(id)
WHERE roles.name = public.rbac_role_org_super_admin()
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid('transfer_rls_member'),
  roles.id,
  public.rbac_scope_org(),
  '12600000-0000-4000-8000-000000000124'::uuid,
  tests.get_supabase_uid('transfer_rls_admin'),
  'pgTAP transfer RLS member source only',
  true
FROM public.roles
WHERE roles.name = public.rbac_role_org_member()
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
  'com.test.transfer.rls.authenticated',
  '',
  tests.get_supabase_uid('transfer_rls_admin'),
  'Transfer RLS authenticated app',
  '12600000-0000-4000-8000-000000000124'
);

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES (
  1260601,
  'transfer-rls-channel',
  'com.test.transfer.rls.authenticated',
  '12600000-0000-4000-8000-000000000124',
  tests.get_supabase_uid('transfer_rls_admin')
);

CREATE TEMP TABLE transfer_rls_channel_binding_target AS
SELECT
  roles.id AS role_id,
  apps.id AS app_id,
  channels.rbac_id AS channel_rbac_id
FROM public.roles
CROSS JOIN public.apps
CROSS JOIN public.channels
WHERE roles.name = public.rbac_role_channel_reader()
  AND roles.scope_type = public.rbac_scope_channel()
  AND apps.app_id = 'com.test.transfer.rls.authenticated'
  AND channels.id = 1260601;

GRANT SELECT ON transfer_rls_channel_binding_target TO authenticated;

SELECT tests.authenticate_as('transfer_rls_admin');
SELECT lives_ok(
  $$
    SELECT public.transfer_app(
      'com.test.transfer.rls.authenticated',
      '12600000-0000-4000-8000-000000000125'::uuid
    )
  $$,
  'transfer_app succeeds before RLS checks'
);

SELECT tests.authenticate_as('transfer_rls_member');

SELECT throws_ok(
  $$
    INSERT INTO public.channel_permission_overrides (
      principal_type,
      principal_id,
      channel_id,
      permission_key,
      is_allowed
    )
    VALUES (
      public.rbac_principal_user(),
      tests.get_supabase_uid('transfer_rls_member'),
      1260601,
      public.rbac_perm_channel_update_settings(),
      true
    )
  $$,
  '42501',
  'new row violates row-level security policy for table "channel_permission_overrides"',
  'former org member cannot insert a channel permission override after transfer'
);

SELECT lives_ok(
  $$
    UPDATE public.channel_permission_overrides
    SET is_allowed = true
    WHERE channel_id = 1260601
  $$,
  'former org member update runs but touches no visible override rows'
);

SELECT throws_ok(
  $$
    INSERT INTO public.role_bindings (
      principal_type,
      principal_id,
      role_id,
      scope_type,
      org_id,
      app_id,
      channel_id,
      granted_by,
      reason,
      is_direct
    )
    SELECT
      public.rbac_principal_user(),
      tests.get_supabase_uid('transfer_rls_member'),
      target.role_id,
      public.rbac_scope_channel(),
      '12600000-0000-4000-8000-000000000125'::uuid,
      target.app_id,
      target.channel_rbac_id,
      tests.get_supabase_uid('transfer_rls_member'),
      'pgTAP transfer RLS member binding attempt',
      true
    FROM transfer_rls_channel_binding_target AS target
  $$,
  '42501',
  'new row violates row-level security policy for table "role_bindings"',
  'former org member cannot insert a channel role_binding after transfer'
);

SELECT is(
  (
    SELECT count(*)::integer
    FROM public.channel_permission_overrides
    WHERE channel_id = 1260601
  ),
  0,
  'no channel permission overrides exist after member insert attempt'
);

SELECT ok(
  NOT public.rbac_check_permission_direct(
    public.rbac_perm_channel_update_settings(),
    tests.get_supabase_uid('transfer_rls_member'),
    '12600000-0000-4000-8000-000000000125'::uuid,
    'com.test.transfer.rls.authenticated',
    1260601,
    NULL::text
  ),
  'former org member still has no channel update_settings after failed writes'
);

SELECT tests.clear_authentication();

SELECT * FROM finish();

ROLLBACK;
