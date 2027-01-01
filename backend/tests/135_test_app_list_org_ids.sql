-- Keep the ID-only GET /app lookup in sync with both halves of get_orgs_v6().
BEGIN;
SELECT plan(11);

-- Include stale bindings (moved apps and missing orgs) without running triggers.
SET LOCAL session_replication_role = replica;
CREATE FUNCTION pg_temp.id(label text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT md5('app-list-' || label)::uuid $$;

-- Policy failures redact details in v7 but keep the organization ID.
INSERT INTO public.orgs (id, created_by, name, management_email, enforcing_2fa, password_policy_config)
SELECT pg_temp.id(label), pg_temp.id('actor'), label, label || '@example.test',
    label = 'direct', CASE WHEN label = 'app' THEN '{"enabled":true}'::jsonb END
FROM unnest(ARRAY[
    'direct', 'invited', 'app-invite', 'channel-invite', 'metadata', 'hidden', 'group', 'group-hidden', 'expired', 'expired-group',
    'actor-only', 'key-only', 'expired-key-role', 'old-owner', 'overlap',
    'app', 'channel-app', 'channel', 'group-app', 'group-channel-app', 'group-channel'
]) AS label;

-- An org invite can overlap an existing app grant. The org must still appear once.
INSERT INTO public.org_users (user_id, org_id, rbac_role_name, is_invite)
SELECT pg_temp.id('actor'), pg_temp.id(label), 'org_member', label IN ('invited', 'overlap')
FROM unnest(ARRAY['invited', 'metadata', 'overlap']) AS label;

INSERT INTO public.groups (id, org_id, name) VALUES (pg_temp.id('team'), pg_temp.id('group'), 'team');
INSERT INTO public.group_members (group_id, user_id) VALUES (pg_temp.id('team'), pg_temp.id('actor'));

INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
SELECT pg_temp.id('app-' || label), 'test.list.' || replace(label, '-', ''), '', pg_temp.id('actor'), label, pg_temp.id(label)
FROM unnest(ARRAY['overlap', 'app-invite', 'channel-invite', 'app', 'channel-app', 'channel', 'group-app', 'group-channel-app', 'group-channel']) AS label;
INSERT INTO public.channels (rbac_id, name, app_id, version, owner_org, created_by)
SELECT pg_temp.id('ch-' || name), 'test', app_id, 1, owner_org, user_id
FROM public.apps WHERE id IN (pg_temp.id('app-channel'), pg_temp.id('app-group-channel'), pg_temp.id('app-channel-invite'));

-- Each scoped invitation is the actor's only membership in its organization.
INSERT INTO public.org_users (user_id, org_id, app_id, channel_id, is_invite)
SELECT pg_temp.id('actor'), owner_org, app_id, NULL, true FROM public.apps WHERE id = pg_temp.id('app-app-invite')
UNION ALL
SELECT pg_temp.id('actor'), owner_org, app_id, id, true FROM public.channels WHERE rbac_id = pg_temp.id('ch-channel-invite');

INSERT INTO public.apikeys (id, user_id, key, key_hash, name, rbac_id, expires_at) VALUES
(94135, pg_temp.id('actor'), NULL, encode(extensions.digest('list-test', 'sha256'), 'hex'), 'hashed', pg_temp.id('key'), NULL),
(94136, pg_temp.id('actor'), 'list-empty', NULL, 'unscoped', pg_temp.id('empty'), NULL),
(94137, pg_temp.id('actor'), 'list-expired', NULL, 'expired', pg_temp.id('expired-key'), now() - interval '1 day'),
(94138, pg_temp.id('actor'), 'list-scoped', NULL, 'scoped', pg_temp.id('scoped'), NULL);

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, expires_at)
SELECT 'apikey', pg_temp.id('key'), (SELECT id FROM public.roles WHERE name = 'org_admin'),
    'org', id, pg_temp.id('actor'), CASE WHEN name = 'expired-key-role' THEN now() END
FROM public.orgs WHERE created_by = pg_temp.id('actor') AND name <> 'actor-only';

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
SELECT 'apikey', pg_temp.id('key'), id, 'org', pg_temp.id('missing'), pg_temp.id('actor')
FROM public.roles WHERE name = 'org_admin';

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by)
SELECT 'apikey', pg_temp.id('scoped'), id, scope_type, pg_temp.id('old-owner'), pg_temp.id('app-app'),
    CASE WHEN name = 'channel_reader' THEN pg_temp.id('ch-channel') END, pg_temp.id('actor')
FROM public.roles WHERE name IN ('app_reader', 'channel_reader');

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, expires_at)
SELECT b.kind, pg_temp.id(CASE WHEN b.kind = 'group' THEN 'team' ELSE 'actor' END),
    r.id, r.scope_type, pg_temp.id(b.org), pg_temp.id('app-' || b.app), pg_temp.id('ch-' || b.channel),
    pg_temp.id('actor'), CASE WHEN b.org IN ('expired', 'expired-group') THEN now() END
FROM (VALUES
    ('user', 'org_admin', 'direct', NULL, NULL),
    ('user', 'org_admin', 'actor-only', NULL, NULL),
    ('user', 'org_admin', 'expired-key-role', NULL, NULL),
    ('user', 'org_admin', 'expired', NULL, NULL),
    ('user', 'org_billing_reader', 'hidden', NULL, NULL),
    ('user', 'org_admin', 'missing', NULL, NULL),
    ('user', 'app_reader', 'overlap', 'overlap', NULL),
    ('group', 'org_billing_reader', 'group-hidden', NULL, NULL),
    ('group', 'org_admin', 'expired-group', NULL, NULL),
    ('user', 'app_reader', 'old-owner', 'app', NULL),
    -- Give each channel binding a distinct recorded app owner so an app_reader
    -- grant cannot hide a missing owner when a channel has moved.
    ('user', 'channel_reader', 'old-owner', 'channel-app', 'channel'),
    ('group', 'app_reader', 'group', 'group-app', NULL),
    ('group', 'channel_reader', 'group', 'group-channel-app', 'group-channel')
) AS b (kind, role_name, org, app, channel)
JOIN public.roles r ON r.name = b.role_name;
SET LOCAL session_replication_role = origin;

SET LOCAL ROLE anon;
SET LOCAL request.headers = '{"capgkey":"list-test"}';
SELECT results_eq(
    'SELECT gid FROM public.get_app_list_org_ids() ORDER BY gid',
    'SELECT gid FROM public.get_orgs_v6() ORDER BY gid',
    'hashed API key sees the same intersection as v6, with no duplicates'
);
SELECT set_eq(
    'SELECT gid FROM public.get_app_list_org_ids()',
    ARRAY[pg_temp.id('direct'), pg_temp.id('invited'), pg_temp.id('app-invite'), pg_temp.id('channel-invite'),
          pg_temp.id('group'), pg_temp.id('group-hidden'),
          pg_temp.id('overlap'), pg_temp.id('app'), pg_temp.id('channel-app'), pg_temp.id('channel'),
          pg_temp.id('group-app'), pg_temp.id('group-channel-app'), pg_temp.id('group-channel')],
    'includes invites and current owners, excludes metadata, hidden direct roles, expired and one-sided grants'
);

SET LOCAL request.headers = '{"capgkey":"list-scoped"}';
SELECT results_eq(
    'SELECT gid FROM public.get_app_list_org_ids() ORDER BY gid',
    'SELECT gid FROM public.get_orgs_v6() ORDER BY gid',
    'limited app and channel grants match v6'
);
SELECT set_eq(
    'SELECT gid FROM public.get_app_list_org_ids()',
    ARRAY[pg_temp.id('app'), pg_temp.id('channel')],
    'limited key can select only the intersecting current owners'
);
SET LOCAL request.headers = '{"capgkey":"list-empty"}';
SELECT is_empty('SELECT gid FROM public.get_app_list_org_ids()', 'no key bindings yields an empty ID set');
SET LOCAL request.headers = '{"capgkey":"list-expired"}';
SELECT throws_ok('SELECT gid FROM public.get_app_list_org_ids()', 'P0001', 'Invalid API key provided', 'expired key');
SET LOCAL request.headers = '{"capgkey":"list-invalid"}';
SELECT throws_ok('SELECT gid FROM public.get_app_list_org_ids()', 'P0001', 'Invalid API key provided', 'unknown key');
SET LOCAL request.headers = '{}';
SELECT throws_ok('SELECT gid FROM public.get_app_list_org_ids()', 'P0001',
    'No authentication provided - API key or valid session required', 'no request identity');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', pg_temp.id('actor')::text, true);
SELECT results_eq(
    'SELECT gid FROM public.get_app_list_org_ids() ORDER BY gid',
    'SELECT gid FROM public.get_orgs_v6() ORDER BY gid',
    'JWT membership matches v6'
);
SET LOCAL request.headers = '{"capgkey":"list-test"}';
SELECT set_config('request.jwt.claim.sub', pg_temp.id('other')::text, true);
SELECT is_empty('SELECT gid FROM public.get_app_list_org_ids()', 'JWT selects the actor even with a key header');
SET LOCAL request.headers = '{"capgkey":"list-expired"}';
SELECT throws_ok('SELECT gid FROM public.get_app_list_org_ids()', 'P0001', 'API key has expired', 'JWT with expired key');

SELECT finish();
ROLLBACK;
