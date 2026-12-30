-- apikey_has_current_org_create_capability ignores self-created org bindings.
BEGIN;

SELECT plan(6);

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
  v_renewed timestamptz := pg_catalog.now() + interval '14 days';
  v_rbac_id uuid := gen_random_uuid();
  v_user uuid := '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid;
  v_origin_org uuid := gen_random_uuid();
  v_created_org uuid := gen_random_uuid();
  v_stamped_org uuid := gen_random_uuid();
  v_stamped_by uuid;
  v_key text := gen_random_uuid()::text;
  v_admin_role uuid;
  v_binding_expires timestamptz;
  v_apikey_id bigint;
BEGIN
  INSERT INTO public.orgs (id, name, management_email, created_by)
  VALUES (v_origin_org, 'expiry trigger origin org', 'test@capgo.app', v_user);

  INSERT INTO public.apikeys (user_id, key, name, rbac_id, expires_at)
  VALUES (v_user, v_key, 'org create expiry fixture', v_rbac_id, v_expires)
  RETURNING id INTO v_apikey_id;

  INSERT INTO public.apikey_global_permissions (
    apikey_rbac_id,
    permission_key,
    granted_by,
    reason
  )
  VALUES (
    v_rbac_id,
    public.rbac_perm_org_create(),
    v_user,
    'pgtap org create expiry'
  );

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
    'pgtap org create expiry origin',
    true
  );

  PERFORM set_config(
    'request.headers',
    format('{"capgkey":"%s"}', v_key),
    true
  );

  INSERT INTO public.orgs (
    id,
    name,
    management_email,
    created_by,
    created_via_apikey_rbac_id
  )
  VALUES (
    v_created_org,
    'expiry trigger created org',
    'test@capgo.app',
    v_user,
    v_rbac_id
  );

  SELECT rb.expires_at
  INTO v_binding_expires
  FROM public.role_bindings AS rb
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = v_rbac_id
    AND rb.org_id = v_created_org
    AND rb.reason = 'Auto-granted to API key on org creation';

  PERFORM set_config(
    'tests.apikey_org_create_binding_expiry_matches',
    CASE
      WHEN v_binding_expires IS NOT DISTINCT FROM v_expires THEN 'true'
      ELSE 'false'
    END,
    true
  );

  UPDATE public.apikeys AS ak
  SET expires_at = v_renewed
  WHERE ak.id = v_apikey_id;

  SELECT rb.expires_at
  INTO v_binding_expires
  FROM public.role_bindings AS rb
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = v_rbac_id
    AND rb.org_id = v_created_org
    AND rb.reason = 'Auto-granted to API key on org creation';

  PERFORM set_config(
    'tests.apikey_org_create_binding_expiry_renews',
    CASE
      WHEN v_binding_expires IS NOT DISTINCT FROM v_renewed THEN 'true'
      ELSE 'false'
    END,
    true
  );

  INSERT INTO public.orgs (id, name, management_email, created_by)
  VALUES (v_stamped_org, 'stamp trigger created org', 'test@capgo.app', v_user)
  RETURNING created_via_apikey_rbac_id INTO v_stamped_by;

  PERFORM set_config(
    'tests.apikey_org_create_stamped',
    CASE WHEN v_stamped_by = v_rbac_id THEN 'true' ELSE 'false' END,
    true
  );

  -- A bootstrap binding later changed to org_admin is a normal binding: renewal must not move it.
  UPDATE public.role_bindings AS rb
  SET role_id = v_admin_role
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = v_rbac_id
    AND rb.org_id = v_created_org
    AND rb.reason = 'Auto-granted to API key on org creation';

  UPDATE public.apikeys AS ak
  SET expires_at = v_renewed + interval '7 days'
  WHERE ak.id = v_apikey_id;

  SELECT rb.expires_at
  INTO v_binding_expires
  FROM public.role_bindings AS rb
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = v_rbac_id
    AND rb.org_id = v_created_org
    AND rb.role_id = v_admin_role
    AND rb.reason = 'Auto-granted to API key on org creation';

  PERFORM set_config(
    'tests.apikey_org_create_downgraded_expiry_kept',
    CASE WHEN v_binding_expires = v_renewed THEN 'true' ELSE 'false' END,
    true
  );
END $$;

SELECT is(
  current_setting('tests.apikey_org_create_binding_expiry_matches', true),
  'true',
  'bootstrap binding from org-create trigger follows apikeys.expires_at'
);

SELECT is(
  current_setting('tests.apikey_org_create_binding_expiry_renews', true),
  'true',
  'bootstrap binding expires_at tracks apikeys.expires_at renewal'
);

SELECT is(
  current_setting('tests.apikey_org_create_stamped', true),
  'true',
  'org inserted with an org.create API key is stamped with that key'
);

SELECT is(
  current_setting('tests.apikey_org_create_downgraded_expiry_kept', true),
  'true',
  'bootstrap binding downgraded to org_admin keeps its expiry when the key is renewed'
);

SELECT * FROM finish();

ROLLBACK;
