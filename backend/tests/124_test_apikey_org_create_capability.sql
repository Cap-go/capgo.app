-- apikey_has_current_org_create_capability ignores self-created org bindings.
BEGIN;

SELECT plan(13);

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

-- POST /organization inserts on a direct connection that only sets the key header:
-- no role and no JWT claims, so the request role is 'none'.
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.role', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);

DO $$
DECLARE
  v_rbac_id uuid := '12400000-0000-4000-8000-0000000000a1'::uuid;
  v_no_permission_rbac_id uuid := '12400000-0000-4000-8000-0000000000a2'::uuid;
  v_no_capability_rbac_id uuid := '12400000-0000-4000-8000-0000000000a3'::uuid;
  v_expired_rbac_id uuid := '12400000-0000-4000-8000-0000000000a4'::uuid;
  v_origin_org uuid := gen_random_uuid();
  v_user uuid := '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid;
  v_key text := gen_random_uuid()::text;
BEGIN
  PERFORM set_config('request.headers', '{}', true);

  INSERT INTO public.orgs (id, name, management_email, created_by)
  VALUES (v_origin_org, 'header only origin org', 'test@capgo.app', v_user);

  -- The grant functions run against an org the key did not create.
  INSERT INTO public.orgs (id, name, management_email, created_by)
  VALUES ('12400000-0000-4000-8000-0000000000b2'::uuid, 'grant target org', 'test@capgo.app', v_user);

  INSERT INTO public.apikeys (user_id, key, name, rbac_id, expires_at)
  VALUES
    (v_user, v_key, 'header only fixture', v_rbac_id, pg_catalog.now() + interval '7 days'),
    (v_user, gen_random_uuid()::text, 'no permission fixture', v_no_permission_rbac_id, NULL),
    (v_user, gen_random_uuid()::text, 'no capability fixture', v_no_capability_rbac_id, NULL),
    (v_user, gen_random_uuid()::text, 'expired fixture', v_expired_rbac_id, pg_catalog.now() - interval '1 day');

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
  SELECT public.rbac_principal_apikey(), principal_id, roles.id, public.rbac_scope_org(), v_origin_org, v_user, 'pgtap header only origin', true
  FROM public.roles
  CROSS JOIN pg_catalog.unnest(ARRAY[v_rbac_id, v_no_permission_rbac_id, v_expired_rbac_id]) AS principal_id
  WHERE roles.name = public.rbac_role_org_admin()
    AND roles.scope_type = public.rbac_scope_org();

  INSERT INTO public.apikey_global_permissions (apikey_rbac_id, permission_key, granted_by, reason)
  SELECT principal_id, public.rbac_perm_org_create(), v_user, 'pgtap header only'
  FROM pg_catalog.unnest(ARRAY[v_rbac_id, v_no_capability_rbac_id, v_expired_rbac_id]) AS principal_id;

  PERFORM set_config('request.headers', format('{"capgkey":"%s"}', v_key), true);
END $$;

SELECT is(
  public.current_request_role(),
  'none',
  'the fixture has no request role, like the direct API connection'
);

INSERT INTO public.orgs (id, name, management_email, created_by)
VALUES ('12400000-0000-4000-8000-0000000000b1'::uuid, 'header only created org', 'test@capgo.app', '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid);

SELECT is(
  (SELECT created_via_apikey_rbac_id FROM public.orgs WHERE id = '12400000-0000-4000-8000-0000000000b1'::uuid),
  '12400000-0000-4000-8000-0000000000a1'::uuid,
  'org inserted with only the key header set is stamped with that key'
);

SELECT set_config('request.headers', '{}', true);

CREATE FUNCTION pg_temp.grant_on_create(p_rbac_id uuid) RETURNS void LANGUAGE sql SET search_path = '' AS $$
  SELECT public.grant_apikey_org_super_admin_on_org_create(
    p_rbac_id,
    (SELECT id FROM public.roles WHERE name = public.rbac_role_org_super_admin() AND scope_type = public.rbac_scope_org()),
    '12400000-0000-4000-8000-0000000000b2'::uuid,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid
  )
$$;

SELECT throws_ok(
  $$SELECT pg_temp.grant_on_create('12400000-0000-4000-8000-0000000000a4'::uuid)$$,
  'P0001', 'apikey_expired',
  'an expired key gets no org-create grant'
);

SELECT throws_ok(
  $$SELECT pg_temp.grant_on_create('12400000-0000-4000-8000-0000000000a2'::uuid)$$,
  'P0001', 'permission_denied',
  'a key without org.create gets no org-create grant'
);

SELECT throws_ok(
  $$SELECT pg_temp.grant_on_create('12400000-0000-4000-8000-0000000000a3'::uuid)$$,
  'P0001', 'permission_denied',
  'a key without a current org admin binding gets no org-create grant'
);

SELECT lives_ok(
  $$SELECT pg_temp.grant_on_create('12400000-0000-4000-8000-0000000000a1'::uuid)$$,
  'a current key with org.create gets the org-create grant'
);

SELECT is(
  (
    SELECT pg_catalog.count(*)
    FROM public.role_bindings AS rb
    INNER JOIN public.apikeys AS ak ON ak.rbac_id = rb.principal_id
    WHERE rb.org_id = '12400000-0000-4000-8000-0000000000b2'::uuid
      AND rb.principal_type = public.rbac_principal_apikey()
      AND rb.principal_id = '12400000-0000-4000-8000-0000000000a1'::uuid
      AND rb.expires_at = ak.expires_at
  ),
  1::bigint,
  'only the current key is bound, with the expiry of the key'
);

SELECT * FROM finish();

ROLLBACK;
