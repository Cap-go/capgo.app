-- public.role_bindings_readable_ids() decides which role bindings a user can read
-- (members, groups and API keys screens). One extra id is a leak, one missing id
-- breaks a screen: pin the exact set for each visibility rule.
BEGIN;

SELECT plan(19);

-- Fixtures skip triggers and foreign keys so stale rows (expired, moved app,
-- group from another org) can be created directly. Rolled back at the end.
SET LOCAL session_replication_role = replica;

CREATE FUNCTION pg_temp.id(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT md5('rb-readable-' || p_name)::uuid $$;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT pg_temp.id(o), pg_temp.id('admin_a'), o, o || '@example.test'
FROM unnest(ARRAY['org_a', 'org_b']) AS o;

-- app_moved was transferred from org_a to org_b
INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
SELECT pg_temp.id(a.name), 'com.rbreadable.' || replace(a.name, '_', '.'), '', pg_temp.id('admin_a'), a.name, pg_temp.id(a.org)
FROM (VALUES ('app_a1', 'org_a'), ('app_a2', 'org_a'), ('app_b1', 'org_b'), ('app_moved', 'org_b')) AS a (name, org);

INSERT INTO public.channels (rbac_id, name, app_id, version, owner_org, created_by)
SELECT pg_temp.id(c.name), c.name, 'com.rbreadable.' || c.app, 1, pg_temp.id('org_a'), pg_temp.id('admin_a')
FROM (VALUES ('ch_a1', 'app.a1'), ('ch_a2', 'app.a2')) AS c (name, app);

-- user_removed keeps a binding but has no org_users row any more
INSERT INTO public.org_users (user_id, org_id, rbac_role_name)
SELECT pg_temp.id(u.name), pg_temp.id(u.org), 'org_member'
FROM (VALUES
    ('admin_a', 'org_a'), ('admin_b', 'org_b'), ('app_manager', 'org_a'), ('app_member', 'org_a'),
    ('group_member', 'org_a'), ('foreign_group_member', 'org_b'), ('expired_admin', 'org_a'),
    ('expired_member', 'org_a'), ('moved_member', 'org_a')
) AS u (name, org);

INSERT INTO public.groups (id, org_id, name) VALUES
(pg_temp.id('group_a'), pg_temp.id('org_a'), 'group a'),
(pg_temp.id('group_b'), pg_temp.id('org_b'), 'group b');
INSERT INTO public.group_members (group_id, user_id) VALUES
(pg_temp.id('group_a'), pg_temp.id('group_member')),
(pg_temp.id('group_b'), pg_temp.id('foreign_group_member'));

INSERT INTO public.apikeys (id, user_id, key, name, rbac_id) VALUES
(94134, pg_temp.id('admin_a'), 'rb-readable-key', 'rb readable key', pg_temp.id('key'));

INSERT INTO public.role_bindings (id, reason, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, channel_id, granted_by, expires_at)
SELECT
    pg_temp.id('binding ' || b.label),
    b.label,
    b.principal_type,
    pg_temp.id(b.principal),
    (SELECT id FROM public.roles WHERE name = b.role_name),
    split_part(b.role_name, '_', 1),
    pg_temp.id(b.org),
    pg_temp.id(b.app),
    CASE WHEN b.role_name = 'bundle_reader' THEN 94134 END,
    pg_temp.id(b.channel),
    pg_temp.id('admin_a'),
    CASE WHEN b.expired THEN now() - interval '1 day' END
FROM (VALUES
    ('a org admin', 'user', 'admin_a', 'org_super_admin', 'org_a', NULL, NULL, false),
    ('a org admin expired', 'user', 'expired_admin', 'org_super_admin', 'org_a', NULL, NULL, true),
    ('a org key', 'apikey', 'key', 'org_admin', 'org_a', NULL, NULL, false),
    ('a1 manager', 'user', 'app_manager', 'app_admin', 'org_a', 'app_a1', NULL, false),
    ('a1 member', 'user', 'app_member', 'app_reader', 'org_a', 'app_a1', NULL, false),
    ('a1 member expired', 'user', 'expired_member', 'app_reader', 'org_a', 'app_a1', NULL, true),
    ('a1 key', 'apikey', 'key', 'app_reader', 'org_a', 'app_a1', NULL, false),
    ('a1 bundle key', 'apikey', 'key', 'bundle_reader', 'org_a', 'app_a1', NULL, false),
    ('a1 channel key', 'apikey', 'key', 'channel_reader', 'org_a', 'app_a1', 'ch_a1', false),
    ('a2 group', 'group', 'group_a', 'app_reader', 'org_a', 'app_a2', NULL, false),
    ('a2 foreign group', 'group', 'group_b', 'app_reader', 'org_a', 'app_a2', NULL, false),
    ('a2 removed user', 'user', 'user_removed', 'app_reader', 'org_a', 'app_a2', NULL, false),
    ('a2 channel key', 'apikey', 'key', 'channel_reader', 'org_a', 'app_a2', 'ch_a2', false),
    ('moved app, old org', 'user', 'moved_member', 'app_reader', 'org_a', 'app_moved', NULL, false),
    ('moved app, new org', 'apikey', 'key', 'app_reader', 'org_b', 'app_moved', NULL, false),
    ('b org admin', 'user', 'admin_b', 'org_super_admin', 'org_b', NULL, NULL, false),
    ('b1 key', 'apikey', 'key', 'app_reader', 'org_b', 'app_b1', NULL, false)
) AS b (label, principal_type, principal, role_name, org, app, channel, expired);

SET LOCAL session_replication_role = origin;

-- Labels readable by a JWT user. No DISTINCT here, so a duplicated id fails too.
CREATE FUNCTION pg_temp.readable(p_user text) RETURNS text[]
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM set_config('request.headers', '{}', true);
  PERFORM set_config('request.jwt.claims', CASE WHEN p_user IS NULL THEN ''
    ELSE json_build_object('sub', pg_temp.id(p_user), 'role', 'authenticated')::text END, true);
  RETURN (
    SELECT COALESCE(array_agg(COALESCE(b.reason, ids.id::text) ORDER BY b.reason COLLATE "C"), '{}')
    FROM unnest(public.role_bindings_readable_ids()) AS ids (id)
    LEFT JOIN public.role_bindings AS b ON b.id = ids.id
  );
END;
$$;

SELECT is(
    pg_temp.readable('admin_a'),
    ARRAY[
        'a org admin', 'a org admin expired', 'a org key', 'a1 bundle key', 'a1 channel key', 'a1 key', 'a1 manager',
        'a1 member', 'a1 member expired', 'a2 channel key', 'a2 foreign group', 'a2 group', 'a2 removed user', 'moved app, old org'
    ],
    'org admin reads every binding of the org, any scope, expired included, each once'
);
SELECT is(
    pg_temp.readable('admin_b'),
    ARRAY['b org admin', 'b1 key', 'moved app, new org', 'moved app, old org'],
    'new org admin also reads bindings of a moved app still attached to the old org'
);
SELECT is(
    pg_temp.readable('app_manager'),
    ARRAY['a1 channel key', 'a1 key', 'a1 manager', 'a1 member', 'a1 member expired'],
    'app manager reads the app and channel bindings of that app only, not its bundle bindings'
);
SELECT is(
    pg_temp.readable('app_member'),
    ARRAY['a1 key', 'a1 manager', 'a1 member', 'a1 member expired'],
    'plain app member reads app bindings but no channel or org binding'
);
SELECT is(
    pg_temp.readable('group_member'),
    ARRAY['a2 foreign group', 'a2 group', 'a2 removed user'],
    'app access through a group reads the app bindings'
);
SELECT is(
    pg_temp.readable('user_removed'),
    ARRAY['a2 foreign group', 'a2 group', 'a2 removed user'],
    'a live app binding still counts after the org_users row is gone'
);
SELECT is(pg_temp.readable('foreign_group_member'), '{}'::text[], 'a group from another org grants nothing');
SELECT is(pg_temp.readable('expired_admin'), '{}'::text[], 'an expired org binding grants nothing');
SELECT is(pg_temp.readable('expired_member'), '{}'::text[], 'an expired app binding grants nothing');
SELECT is(pg_temp.readable('moved_member'), '{}'::text[], 'a binding left in the old org of a moved app grants nothing');
SELECT is(pg_temp.readable('no_org_user'), '{}'::text[], 'a user without org or binding reads nothing');
SELECT is(pg_temp.readable('key'), '{}'::text[], 'an API key binding is not matched by a user with the same id');

SELECT pg_temp.readable(NULL);
SELECT is(public.role_bindings_readable_ids(), '{}'::uuid[], 'no session gets an empty array, not NULL');
SELECT set_config('request.headers', '{"capgkey":"rb-readable-key"}', true);
SELECT is(public.role_bindings_readable_ids(), '{}'::uuid[], 'an API key without a user session reads nothing');

-- Same answer through the RLS policy, as the console queries it.
SELECT pg_temp.readable('app_member');
SET LOCAL ROLE authenticated;
SELECT results_eq(
    'SELECT reason FROM public.role_bindings ORDER BY reason COLLATE "C"',
    ARRAY['a1 key', 'a1 manager', 'a1 member', 'a1 member expired'],
    'role_bindings_select policy returns exactly the readable set'
);
RESET ROLE;

SELECT ok(
    (SELECT prosecdef AND provolatile = 's' AND proconfig = ARRAY['search_path=""'] FROM pg_proc WHERE oid = 'public.role_bindings_readable_ids()'::regprocedure),
    'stays SECURITY DEFINER, STABLE, with an empty search_path'
);
SELECT is(
    (SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'public.role_bindings_readable_ids()'::regprocedure),
    'postgres',
    'stays owned by postgres'
);
SELECT ok(
    has_function_privilege('authenticated', 'public.role_bindings_readable_ids()', 'EXECUTE')
    AND has_function_privilege('service_role', 'public.role_bindings_readable_ids()', 'EXECUTE'),
    'authenticated and service_role can execute'
);
SELECT ok(
    NOT has_function_privilege('anon', 'public.role_bindings_readable_ids()', 'EXECUTE'),
    'anon cannot execute'
);

SELECT * FROM finish();

ROLLBACK;
