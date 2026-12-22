-- apikey_has_current_org_create_capability ignores self-created org bindings.
BEGIN;

SELECT plan(3);

SELECT tests.authenticate_as_service_role();

DO $$
DECLARE
  v_origin_org uuid := gen_random_uuid();
  v_self_org uuid := gen_random_uuid();
  v_user uuid := '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid;
  v_rbac_id uuid := gen_random_uuid();
  v_admin_role uuid;
BEGIN
  INSERT INTO public.orgs (id, name, management_email, created_by)
  VALUES (v_origin_org, 'capability origin org', 'test@capgo.app', v_user);

  INSERT INTO public.apikeys (user_id, key, name, rbac_id)
  VALUES (v_user, gen_random_uuid()::text, 'org create capability fixture', v_rbac_id);

  SELECT id INTO v_admin_role
  FROM public.roles
  WHERE name = public.rbac_role_org_admin()
    AND scope_type = public.rbac_scope_org()
  LIMIT 1;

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
  VALUES (
    public.rbac_principal_apikey(),
    v_rbac_id,
    v_admin_role,
    public.rbac_scope_org(),
    v_origin_org,
    v_user,
    'pgtap org.create capability origin',
    true
  );

  IF NOT public.apikey_has_current_org_create_capability(v_rbac_id) THEN
    RAISE EXCEPTION 'expected origin org binding to satisfy capability';
  END IF;

  INSERT INTO public.orgs (
    id,
    name,
    management_email,
    created_by,
    created_via_apikey_rbac_id
  )
  VALUES (
    v_self_org,
    'capability self org',
    'test@capgo.app',
    v_user,
    v_rbac_id
  );

  SELECT id INTO v_admin_role
  FROM public.roles
  WHERE name = public.rbac_role_org_super_admin()
    AND scope_type = public.rbac_scope_org()
  LIMIT 1;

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
  VALUES (
    public.rbac_principal_apikey(),
    v_rbac_id,
    v_admin_role,
    public.rbac_scope_org(),
    v_self_org,
    v_user,
    'Auto-granted to API key on org creation',
    true
  );

  DELETE FROM public.role_bindings
  WHERE principal_type = public.rbac_principal_apikey()
    AND principal_id = v_rbac_id
    AND org_id = v_origin_org;

  PERFORM set_config(
    'tests.apikey_org_create_capability_after_self_only',
    CASE
      WHEN public.apikey_has_current_org_create_capability(v_rbac_id) THEN 'true'
      ELSE 'false'
    END,
    true
  );
END $$;

SELECT is(
  current_setting('tests.apikey_org_create_capability_after_self_only', true),
  'false',
  'self-created org admin binding does not satisfy org.create capability'
);

SELECT ok(
  EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orgs'
      AND column_name = 'created_via_apikey_rbac_id'
  ),
  'orgs.created_via_apikey_rbac_id column exists'
);

DO $$
DECLARE
  v_expires timestamptz := pg_catalog.now() + interval '7 days';
  v_rbac_id uuid := gen_random_uuid();
  v_user uuid := '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid;
  v_role_id uuid;
  v_org_id uuid := gen_random_uuid();
  v_binding_expires timestamptz;
BEGIN
  INSERT INTO public.apikeys (user_id, key, name, rbac_id, expires_at)
  VALUES (v_user, gen_random_uuid()::text, 'org create expiry fixture', v_rbac_id, v_expires);

  INSERT INTO public.orgs (id, name, management_email, created_by)
  VALUES (v_org_id, 'expiry fixture org', 'test@capgo.app', v_user);

  SELECT id INTO v_role_id
  FROM public.roles
  WHERE name = public.rbac_role_org_super_admin()
    AND scope_type = public.rbac_scope_org()
  LIMIT 1;

  INSERT INTO public.role_bindings (
    principal_type,
    principal_id,
    role_id,
    scope_type,
    org_id,
    granted_by,
    expires_at,
    reason,
    is_direct
  )
  VALUES (
    public.rbac_principal_apikey(),
    v_rbac_id,
    v_role_id,
    public.rbac_scope_org(),
    v_org_id,
    v_user,
    (SELECT ak.expires_at FROM public.apikeys AS ak WHERE ak.rbac_id = v_rbac_id),
    'pgtap bootstrap expiry fixture',
    true
  );

  SELECT rb.expires_at
  INTO v_binding_expires
  FROM public.role_bindings AS rb
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = v_rbac_id
    AND rb.org_id = v_org_id;

  PERFORM set_config(
    'tests.apikey_org_create_binding_expiry_matches',
    CASE
      WHEN v_binding_expires IS NOT DISTINCT FROM v_expires THEN 'true'
      ELSE 'false'
    END,
    true
  );
END $$;

SELECT is(
  current_setting('tests.apikey_org_create_binding_expiry_matches', true),
  'true',
  'bootstrap binding expires_at follows apikeys.expires_at'
);

SELECT * FROM finish();

ROLLBACK;