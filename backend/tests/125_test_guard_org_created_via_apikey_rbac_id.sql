-- Client roles cannot set or clear orgs.created_via_apikey_rbac_id.
BEGIN;

SELECT plan(3);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('org_created_via_guard', 'org_created_via_guard@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
VALUES (
  tests.get_supabase_uid('org_created_via_guard'),
  'org_created_via_guard@test.local',
  pg_catalog.now(),
  pg_catalog.now()
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (
  id,
  created_by,
  name,
  management_email,
  created_via_apikey_rbac_id
)
VALUES (
  '73000000-0000-4000-8000-000000000125',
  tests.get_supabase_uid('org_created_via_guard'),
  'Created via apikey guard org',
  'org-created-via-guard@test.local',
  '00000000-0000-4000-8000-0000000000aa'::uuid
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
  tests.get_supabase_uid('org_created_via_guard'),
  roles.id,
  public.rbac_scope_org(),
  '73000000-0000-4000-8000-000000000125'::uuid,
  tests.get_supabase_uid('org_created_via_guard'),
  'pgTAP created_via_apikey_rbac_id guard',
  true
FROM public.roles AS roles
WHERE roles.name = public.rbac_role_org_admin()
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

SELECT tests.authenticate_as('org_created_via_guard');

SELECT throws_ok(
  $$
    INSERT INTO public.orgs (created_by, name, management_email, created_via_apikey_rbac_id)
    VALUES (
      tests.get_supabase_uid('org_created_via_guard'),
      'Created via apikey client insert',
      'org-created-via-client@test.local',
      '00000000-0000-4000-8000-0000000000aa'::uuid
    )
  $$,
  '42501',
  'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED',
  'an authenticated user cannot set created_via_apikey_rbac_id on insert'
);

SELECT lives_ok(
  $$
    INSERT INTO public.orgs (created_by, name, management_email)
    VALUES (
      tests.get_supabase_uid('org_created_via_guard'),
      'Created without apikey client insert',
      'org-created-without-client@test.local'
    )
  $$,
  'the same insert without created_via_apikey_rbac_id is accepted'
);

SELECT throws_ok(
  $$
    UPDATE public.orgs
    SET created_via_apikey_rbac_id = NULL
    WHERE id = '73000000-0000-4000-8000-000000000125'::uuid
  $$,
  '42501',
  'ORG_CREATED_VIA_APIKEY_CLIENT_WRITE_DENIED',
  'org_admin cannot clear created_via_apikey_rbac_id'
);

SELECT * FROM finish();

ROLLBACK;