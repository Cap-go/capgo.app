BEGIN;

SELECT plan(24);

-- 1. Metadata & grant invariants (published CLI compatibility + search_path hardening)
SELECT ok(
  (
    SELECT p.proconfig @> ARRAY['search_path=""']
    FROM pg_catalog.pg_proc AS p
    WHERE p.oid = 'public.get_accessible_apps_for_apikey_v2(text)'::pg_catalog.regprocedure
  ),
  'get_accessible_apps_for_apikey_v2 pins empty search_path'
);

SELECT ok(
  pg_catalog.has_function_privilege('anon', 'public.get_accessible_apps_for_apikey_v2(text)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('authenticated', 'public.get_accessible_apps_for_apikey_v2(text)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.get_accessible_apps_for_apikey_v2(text)', 'EXECUTE'),
  'get_accessible_apps_for_apikey_v2 preserves EXECUTE grants for anon, authenticated, and service_role'
);

-- 2. Fixtures covering org-scope, app-scope, overlap, channel-scope, expiry,
--    hashed key, 2FA, password policy, group membership, and JWT-vs-capgkey priority.
DO $$
DECLARE
  v_owner uuid := tests.get_supabase_uid('test_admin');
  v_other uuid := tests.get_supabase_uid('test_user');
  v_org_a uuid := '72000000-0000-4000-8000-000000000101'::uuid;
  v_org_b uuid := '72000000-0000-4000-8000-000000000102'::uuid;
  v_org_2fa uuid := '72000000-0000-4000-8000-000000000103'::uuid;
  v_org_pw uuid := '72000000-0000-4000-8000-000000000104'::uuid;
  v_org_group uuid := '72000000-0000-4000-8000-000000000105'::uuid;
  v_app_a1 uuid := '72000000-0000-4000-8000-000000000201'::uuid;
  v_app_a2 uuid := '72000000-0000-4000-8000-000000000202'::uuid;
  v_app_b1 uuid := '72000000-0000-4000-8000-000000000203'::uuid;
  v_app_b2 uuid := '72000000-0000-4000-8000-000000000204'::uuid;
  v_app_2fa uuid := '72000000-0000-4000-8000-000000000205'::uuid;
  v_app_pw uuid := '72000000-0000-4000-8000-000000000206'::uuid;
  v_app_grp uuid := '72000000-0000-4000-8000-000000000207'::uuid;
  v_group_id uuid := '72000000-0000-4000-8000-000000000301'::uuid;
  v_chan_b2_rbac uuid;
  v_key_org_admin_rbac uuid;
  v_key_org_member_rbac uuid;
  v_key_app_reader_rbac uuid;
  v_key_app_notif_rbac uuid;
  v_key_multi_rbac uuid;
  v_key_channel_rbac uuid;
  v_key_expired_rbac uuid;
  v_key_expired_binding_rbac uuid;
  v_key_2fa_pw_rbac uuid;
  v_key_hashed_rbac uuid;
BEGIN
  INSERT INTO public.orgs (id, created_by, name, management_email, enforcing_2fa, password_policy_config) VALUES
    (v_org_a, v_owner, 'Apikey Apps Org A', 'apikey-apps-a@example.com', false, NULL),
    (v_org_b, v_owner, 'Apikey Apps Org B', 'apikey-apps-b@example.com', false, NULL),
    (v_org_2fa, v_owner, 'Apikey Apps Org 2FA', 'apikey-apps-2fa@example.com', true, NULL),
    (v_org_pw, v_owner, 'Apikey Apps Org PW', 'apikey-apps-pw@example.com', false, '{"enabled": true, "minLength": 20}'::jsonb),
    (v_org_group, v_other, 'Apikey Apps Org Group', 'apikey-apps-grp@example.com', false, NULL);

  INSERT INTO public.groups (id, org_id, name, created_by)
  VALUES (v_group_id, v_org_group, 'Apikey Apps Group Readers', v_other);
  INSERT INTO public.group_members (group_id, user_id)
  VALUES (v_group_id, v_owner);
  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_group(), v_group_id, r.id, public.rbac_scope_org(), v_org_group, v_other, true
  FROM public.roles AS r
  WHERE r.name = public.rbac_role_org_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.apps (id, app_id, name, icon_url, owner_org, created_at) VALUES
    (v_app_a1, 'com.test.apikeyapps.a1', 'A1', 'icon', v_org_a, now() - interval '10 minutes'),
    (v_app_a2, 'com.test.apikeyapps.a2', 'A2', 'icon', v_org_a, now() - interval '9 minutes'),
    (v_app_b1, 'com.test.apikeyapps.b1', 'B1', 'icon', v_org_b, now() - interval '8 minutes'),
    (v_app_b2, 'com.test.apikeyapps.b2', 'B2', 'icon', v_org_b, now() - interval '7 minutes'),
    (v_app_2fa, 'com.test.apikeyapps.2fa', '2FA', 'icon', v_org_2fa, now() - interval '6 minutes'),
    (v_app_pw, 'com.test.apikeyapps.pw', 'PW', 'icon', v_org_pw, now() - interval '5 minutes'),
    (v_app_grp, 'com.test.apikeyapps.grp', 'GRP', 'icon', v_org_group, now() - interval '4 minutes');

  INSERT INTO public.channels (name, app_id, created_by, owner_org)
  VALUES ('prod', 'com.test.apikeyapps.b2', v_owner, v_org_b)
  RETURNING rbac_id INTO v_chan_b2_rbac;

  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-org-admin', 'org-admin') RETURNING rbac_id INTO v_key_org_admin_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-org-member', 'org-member') RETURNING rbac_id INTO v_key_org_member_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-app-reader', 'app-reader') RETURNING rbac_id INTO v_key_app_reader_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-app-notif', 'app-notif') RETURNING rbac_id INTO v_key_app_notif_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-multi', 'multi') RETURNING rbac_id INTO v_key_multi_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-channel', 'channel') RETURNING rbac_id INTO v_key_channel_rbac;
  INSERT INTO public.apikeys (user_id, key, name, expires_at) VALUES (v_owner, 'test-ak-expired', 'expired', now() - interval '1 hour') RETURNING rbac_id INTO v_key_expired_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-expired-bind', 'expired-bind') RETURNING rbac_id INTO v_key_expired_binding_rbac;
  INSERT INTO public.apikeys (user_id, key, name) VALUES (v_owner, 'test-ak-2fa-pw', '2fa-pw') RETURNING rbac_id INTO v_key_2fa_pw_rbac;
  INSERT INTO public.apikeys (user_id, key, key_hash, name)
  VALUES (v_owner, NULL, encode(extensions.digest('test-ak-hashed', 'sha256'), 'hex'), 'hashed')
  RETURNING rbac_id INTO v_key_hashed_rbac;

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_org_admin_rbac, r.id, public.rbac_scope_org(), v_org_a, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_org_member_rbac, r.id, public.rbac_scope_org(), v_org_a, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_member() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_app_reader_rbac, r.id, public.rbac_scope_app(), v_org_b, v_app_b1, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_app_reader() AND r.scope_type = public.rbac_scope_app();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_app_notif_rbac, r.id, public.rbac_scope_app(), v_org_b, v_app_b1, v_owner, true
  FROM public.roles AS r WHERE r.name = 'app_notifications' AND r.scope_type = public.rbac_scope_app();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_multi_rbac, r.id, public.rbac_scope_org(), v_org_a, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_super_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_multi_rbac, r.id, public.rbac_scope_app(), v_org_a, v_app_a1, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_app_admin() AND r.scope_type = public.rbac_scope_app();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_multi_rbac, r.id, public.rbac_scope_app(), v_org_b, v_app_b1, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_app_admin() AND r.scope_type = public.rbac_scope_app();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_channel_rbac, r.id, public.rbac_scope_channel(), v_org_b, v_app_b2, v_chan_b2_rbac, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_channel_admin() AND r.scope_type = public.rbac_scope_channel();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_expired_rbac, r.id, public.rbac_scope_org(), v_org_a, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct, expires_at)
  SELECT public.rbac_principal_apikey(), v_key_expired_binding_rbac, r.id, public.rbac_scope_org(), v_org_a, v_owner, true, now() - interval '1 hour'
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_2fa_pw_rbac, r.id, public.rbac_scope_org(), v_org_2fa, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_2fa_pw_rbac, r.id, public.rbac_scope_org(), v_org_pw, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_org_admin() AND r.scope_type = public.rbac_scope_org();

  INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, is_direct)
  SELECT public.rbac_principal_apikey(), v_key_hashed_rbac, r.id, public.rbac_scope_app(), v_org_b, v_app_b2, v_owner, true
  FROM public.roles AS r WHERE r.name = public.rbac_role_app_uploader() AND r.scope_type = public.rbac_scope_app();
END $$;

-- Anonymous context (no JWT)
SELECT tests.clear_authentication();

-- Missing / empty header
SELECT set_config('request.headers', '', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-org-admin')),
  0,
  'returns no rows when request.headers is empty'
);

SELECT set_config('request.headers', '{}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-org-admin')),
  0,
  'returns no rows when capgkey header is absent'
);

-- Mismatched apikey param vs header
SELECT set_config('request.headers', '{"capgkey":"test-ak-org-admin"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('wrong-key')),
  0,
  'returns no rows when apikey argument disagrees with capgkey header'
);

-- Non-existent key
SELECT set_config('request.headers', '{"capgkey":"non-existent-key"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('non-existent-key')),
  0,
  'returns no rows for non-existent API key'
);

-- Org-scoped org_admin key: returns apps in created_at DESC order
SELECT set_config('request.headers', '{"capgkey":"test-ak-org-admin"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-org-admin')),
  ARRAY['com.test.apikeyapps.a2', 'com.test.apikeyapps.a1']::varchar[],
  'org_admin API key returns org apps ordered by created_at DESC'
);

SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2(NULL)),
  ARRAY['com.test.apikeyapps.a2', 'com.test.apikeyapps.a1']::varchar[],
  'NULL apikey argument uses capgkey header'
);

SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('')),
  ARRAY['com.test.apikeyapps.a2', 'com.test.apikeyapps.a1']::varchar[],
  'empty apikey argument uses capgkey header'
);

-- Org-scoped org_member key (no app.read)
SELECT set_config('request.headers', '{"capgkey":"test-ak-org-member"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-org-member')),
  0,
  'org_member API key without app.read returns no apps'
);

-- App-scoped app_reader key
SELECT set_config('request.headers', '{"capgkey":"test-ak-app-reader"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-app-reader')),
  ARRAY['com.test.apikeyapps.b1']::varchar[],
  'app_reader API key returns only the bound app'
);

-- App-scoped app_notifications key (no app.read)
SELECT set_config('request.headers', '{"capgkey":"test-ak-app-notif"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-app-notif')),
  0,
  'app_notifications API key without app.read returns no apps'
);

-- Multi-scope key with overlapping org + app bindings (no duplicates, created_at DESC)
SELECT set_config('request.headers', '{"capgkey":"test-ak-multi"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-multi')),
  ARRAY['com.test.apikeyapps.b1', 'com.test.apikeyapps.a2', 'com.test.apikeyapps.a1']::varchar[],
  'overlapping org and app bindings deduplicate apps and preserve created_at DESC order'
);

-- Channel-scoped key only (does not grant app.read)
SELECT set_config('request.headers', '{"capgkey":"test-ak-channel"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-channel')),
  0,
  'channel-scoped API key returns no apps'
);

-- Expired API key
SELECT set_config('request.headers', '{"capgkey":"test-ak-expired"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-expired')),
  0,
  'expired API key returns no apps'
);

-- Expired role binding
SELECT set_config('request.headers', '{"capgkey":"test-ak-expired-bind"}', true);
SELECT is(
  (SELECT count(*)::int FROM public.get_accessible_apps_for_apikey_v2('test-ak-expired-bind')),
  0,
  'expired role binding returns no apps'
);

-- Hashed API key
SELECT set_config('request.headers', '{"capgkey":"test-ak-hashed"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-hashed')),
  ARRAY['com.test.apikeyapps.b2']::varchar[],
  'hashed API key returns its bound app'
);

-- 2FA + password policy orgs: anonymous API key call ignores 2FA and password policy
SELECT set_config('request.headers', '{"capgkey":"test-ak-2fa-pw"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')),
  ARRAY['com.test.apikeyapps.pw', 'com.test.apikeyapps.2fa']::varchar[],
  'anonymous API key ignores org 2FA and password policy enforcement'
);

-- Exact parity with rbac_check_permission_direct for anonymous API key
-- (run comparison as postgres with empty JWT claims because anon cannot call rbac_check_permission_direct directly)
RESET ROLE;
SELECT set_config('request.jwt.claims', '', true);
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.headers', '{"capgkey":"test-ak-2fa-pw"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')),
  (
    SELECT array_agg(a.app_id ORDER BY a.created_at DESC)
    FROM public.apps AS a
    WHERE public.rbac_check_permission_direct(
      public.rbac_perm_app_read(),
      tests.get_supabase_uid('test_admin'),
      a.owner_org,
      a.app_id,
      NULL,
      'test-ak-2fa-pw'
    )
  ),
  'anonymous API key matches rbac_check_permission_direct exactly'
);

-- JWT of DIFFERENT user + capgkey: still uses API key principal
SELECT tests.authenticate_as('test_user');
SELECT set_config('request.headers', '{"capgkey":"test-ak-2fa-pw"}', true);
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')),
  ARRAY['com.test.apikeyapps.pw', 'com.test.apikeyapps.2fa']::varchar[],
  'JWT for different user with capgkey still evaluates the API key principal'
);

-- JWT of KEY OWNER + matching capgkey: prefers JWT user principal (blocks 2FA/pw orgs, includes group org)
SELECT tests.authenticate_as('test_admin');
SELECT set_config('request.headers', '{"capgkey":"test-ak-2fa-pw"}', true);
SELECT ok(
  NOT ('com.test.apikeyapps.2fa' = ANY (
    COALESCE((SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')), '{}'::varchar[])
  )),
  'JWT key owner with matching capgkey enforces 2FA on 2FA-enforced org'
);

SELECT ok(
  NOT ('com.test.apikeyapps.pw' = ANY (
    COALESCE((SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')), '{}'::varchar[])
  )),
  'JWT key owner with matching capgkey enforces password policy on policy-enforced org'
);

SELECT ok(
  'com.test.apikeyapps.grp' = ANY (
    COALESCE((SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')), '{}'::varchar[])
  ),
  'JWT key owner with matching capgkey includes group-granted org apps'
);

-- Exact parity with rbac_check_permission_direct in JWT key owner mode
-- (run comparison as postgres while keeping test_admin JWT claims so RLS on public.apps does not mask rows)
RESET ROLE;
SELECT is(
  (SELECT array_agg(app_id) FROM public.get_accessible_apps_for_apikey_v2('test-ak-2fa-pw')),
  (
    SELECT array_agg(a.app_id ORDER BY a.created_at DESC)
    FROM public.apps AS a
    WHERE public.rbac_check_permission_direct(
      public.rbac_perm_app_read(),
      tests.get_supabase_uid('test_admin'),
      a.owner_org,
      a.app_id,
      NULL,
      'test-ak-2fa-pw'
    )
  ),
  'JWT key owner with matching capgkey matches rbac_check_permission_direct exactly'
);

SELECT * FROM finish();

ROLLBACK;
