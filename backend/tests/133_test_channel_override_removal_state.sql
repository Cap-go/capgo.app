-- get_channel_permission_override_state returns the caller's permission and the
-- stored override state together, for the channel override panel.
BEGIN;

SELECT plan(25);

SELECT tests.authenticate_as_service_role();
SELECT tests.create_supabase_user('override_state_owner_a', 'override_state_owner_a@test.local');
SELECT tests.create_supabase_user('override_state_admin_a', 'override_state_admin_a@test.local');
SELECT tests.create_supabase_user('override_state_admin_b', 'override_state_admin_b@test.local');
SELECT tests.create_supabase_user('override_state_member', 'override_state_member@test.local');

INSERT INTO public.users (id, email, created_at, updated_at)
SELECT
  tests.get_supabase_uid(fixture.identifier),
  fixture.identifier || '@test.local',
  now(),
  now()
FROM (
  VALUES
    ('override_state_owner_a'),
    ('override_state_admin_a'),
    ('override_state_admin_b'),
    ('override_state_member')
) AS fixture (identifier)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES
  ('13300000-0000-4000-8000-00000000000a', tests.get_supabase_uid('override_state_owner_a'), 'Override state org A', 'override-state-a@test.local'),
  ('13300000-0000-4000-8000-00000000000b', tests.get_supabase_uid('override_state_admin_b'), 'Override state org B', 'override-state-b@test.local');

INSERT INTO public.role_bindings (
  principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct
)
SELECT
  public.rbac_principal_user(),
  tests.get_supabase_uid(fixture.identifier),
  roles.id,
  public.rbac_scope_org(),
  fixture.org_id::uuid,
  tests.get_supabase_uid(fixture.identifier),
  'pgTAP override state',
  true
FROM (
  VALUES
    ('override_state_owner_a', '13300000-0000-4000-8000-00000000000a', public.rbac_role_org_super_admin()),
    ('override_state_admin_a', '13300000-0000-4000-8000-00000000000a', public.rbac_role_org_admin()),
    ('override_state_admin_b', '13300000-0000-4000-8000-00000000000b', public.rbac_role_org_super_admin()),
    ('override_state_member', '13300000-0000-4000-8000-00000000000a', public.rbac_role_org_member())
) AS fixture (identifier, org_id, role_name)
INNER JOIN public.roles
  ON roles.name = fixture.role_name
  AND roles.scope_type = public.rbac_scope_org()
ON CONFLICT DO NOTHING;

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES
  ('com.test.override.state.a', '', tests.get_supabase_uid('override_state_owner_a'), 'Override state app A', '13300000-0000-4000-8000-00000000000a'),
  ('com.test.override.state.b', '', tests.get_supabase_uid('override_state_admin_b'), 'Override state app B', '13300000-0000-4000-8000-00000000000b');

INSERT INTO public.channels (id, name, app_id, owner_org, created_by)
VALUES
  (1330001, 'override-state-a', 'com.test.override.state.a', '13300000-0000-4000-8000-00000000000a', tests.get_supabase_uid('override_state_admin_a')),
  (1330002, 'override-state-b', 'com.test.override.state.b', '13300000-0000-4000-8000-00000000000b', tests.get_supabase_uid('override_state_admin_b'));

-- channel.read is stored for each principal type on both channels,
-- channel.promote_bundle never is.
INSERT INTO public.channel_permission_overrides (
  principal_type, principal_id, channel_id, permission_key, is_allowed
)
SELECT
  principal.principal_type,
  '13300000-0000-4000-8000-0000000000ff',
  channel.id,
  public.rbac_perm_channel_read(),
  false
FROM (
  VALUES
    (public.rbac_principal_user()),
    (public.rbac_principal_group()),
    (public.rbac_principal_apikey())
) AS principal (principal_type)
CROSS JOIN (VALUES (1330001), (1330002)) AS channel (id);

-- An API key that holds app.update_user_roles on app A.
INSERT INTO public.apikeys (id, user_id, key, name)
VALUES (1330003, tests.get_supabase_uid('override_state_owner_a'), 'override-state-test-key', 'Override state key');

INSERT INTO public.role_bindings (
  principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct
)
SELECT
  public.rbac_principal_apikey(),
  apikeys.rbac_id,
  roles.id,
  public.rbac_scope_org(),
  '13300000-0000-4000-8000-00000000000a',
  tests.get_supabase_uid('override_state_owner_a'),
  'pgTAP override state',
  true
FROM public.apikeys
INNER JOIN public.roles
  ON roles.name = public.rbac_role_org_admin()
  AND roles.scope_type = public.rbac_scope_org()
WHERE apikeys.id = 1330003;

CREATE FUNCTION pg_temp.override_state(
  p_app_id text,
  p_channel_id bigint,
  p_principal_type text,
  p_permission_key text
) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT pg_catalog.string_agg(
    pg_catalog.format('%s %s', state.can_read, COALESCE(state.row_exists::text, 'null')),
    ','
  )
  FROM public.get_channel_permission_override_state(
    p_app_id,
    p_channel_id,
    p_principal_type,
    '13300000-0000-4000-8000-0000000000ff',
    p_permission_key
  ) AS state
$$;

SELECT ok(
  has_function_privilege('authenticated', 'public.get_channel_permission_override_state(character varying, bigint, text, uuid, text)', 'EXECUTE'),
  'authenticated can execute the function'
);
SELECT ok(
  has_function_privilege('service_role', 'public.get_channel_permission_override_state(character varying, bigint, text, uuid, text)', 'EXECUTE'),
  'service_role can execute the function'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.get_channel_permission_override_state(character varying, bigint, text, uuid, text)', 'EXECUTE'),
  'anon cannot execute the function'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS p
    CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS acl
    WHERE p.oid = 'public.get_channel_permission_override_state(character varying, bigint, text, uuid, text)'::regprocedure
      AND acl.grantee = 0
  ),
  'PUBLIC has no grant on the function'
);

-- A caller with app.update_user_roles gets the stored state.
SELECT tests.authenticate_as('override_state_admin_a');

SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.read'), 't true', 'app admin sees a stored user override');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'group', 'channel.read'), 't true', 'app admin sees a stored group override');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'apikey', 'channel.read'), 't true', 'app admin sees a stored API key override');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.promote_bundle'), 't false', 'app admin sees an absent user override');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'group', 'channel.promote_bundle'), 't false', 'app admin sees an absent group override');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'apikey', 'channel.promote_bundle'), 't false', 'app admin sees an absent API key override');

-- The channel decides the app, whatever app id is sent.
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330002, 'user', 'channel.read'), 'f null', 'own app id with the channel of another app, row stored');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330002, 'user', 'channel.promote_bundle'), 'f null', 'own app id with the channel of another app, row absent');
SELECT is(pg_temp.override_state('com.test.override.state.b', 1330002, 'user', 'channel.read'), 'f null', 'app and channel of another org');
SELECT is(pg_temp.override_state('com.test.override.state.b', 1330001, 'user', 'channel.read'), 'f null', 'own channel with the app id of another app');
SELECT is(pg_temp.override_state(NULL, 1330001, 'user', 'channel.read'), 'f null', 'own channel without an app id');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1339999, 'user', 'channel.read'), 'f null', 'a channel that does not exist');

-- A member of the org without app.update_user_roles gets the same answer for a
-- stored and an absent override.
SELECT tests.authenticate_as('override_state_member');

SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.read'), 'f null', 'org member, row stored');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.promote_bundle'), 'f null', 'org member, row absent');

SELECT tests.authenticate_as('override_state_admin_b');

SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.read'), 'f null', 'admin of another org, row stored');
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.promote_bundle'), 'f null', 'admin of another org, row absent');

-- A caller who loses the permission no longer reads the row, and does not get
-- an absent state for it.
SELECT tests.clear_authentication();
SELECT tests.authenticate_as_service_role();
DELETE FROM public.role_bindings
WHERE principal_id = tests.get_supabase_uid('override_state_admin_a');
SELECT tests.authenticate_as('override_state_admin_a');

SELECT is(
  (SELECT count(*) FROM public.channel_permission_overrides WHERE channel_id = 1330001),
  0::bigint,
  'a former app admin reads no stored override from the table'
);
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.read'), 'f null', 'a former app admin gets no state for a stored override');

SELECT tests.clear_authentication();

SELECT throws_ok(
  $$SELECT * FROM public.get_channel_permission_override_state('com.test.override.state.a', 1330001, 'user', '13300000-0000-4000-8000-0000000000ff', 'channel.read')$$,
  '42501',
  'permission denied for function get_channel_permission_override_state',
  'an anonymous call is refused'
);

-- No signed-in user: the service role may call it but holds no app permission.
SELECT tests.authenticate_as_service_role();
SELECT is(pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.read'), 'f null', 'a call without a user gets no state');

-- The key itself holds the permission, but the function reads only the
-- signed-in user, so an API key header alone gets no state.
SELECT set_config('request.headers', '{"capgkey": "override-state-test-key"}', true);
SELECT is(
  format(
    'no user: %s, key allowed: %s, state: %s',
    auth.uid() IS NULL,
    public.rbac_check_permission_request(public.rbac_perm_app_update_user_roles(), '13300000-0000-4000-8000-00000000000a', 'com.test.override.state.a', NULL),
    pg_temp.override_state('com.test.override.state.a', 1330001, 'user', 'channel.read')
  ),
  'no user: t, key allowed: t, state: f null',
  'a call with a valid API key header and no user gets no state'
);

SELECT tests.clear_authentication();

SELECT * FROM finish();

ROLLBACK;
