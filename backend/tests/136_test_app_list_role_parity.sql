-- Exercise every role, including roles added by later migrations. Isolate
-- each case in its own org so a second grant cannot mask a membership change.
BEGIN;
SELECT plan(6);
SET LOCAL session_replication_role = replica;

CREATE FUNCTION pg_temp.id(label text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT md5('list-parity-' || label)::uuid $$;

CREATE TEMP TABLE membership_cases AS
SELECT gen_random_uuid() AS org_id, r.id AS role_id, r.scope_type, kind, expiry,
    CASE WHEN r.scope_type <> 'org' THEN gen_random_uuid() END AS moved_org_id,
    r.name || '-' || kind || '-' || expiry AS label,
    row_number() OVER (ORDER BY r.name, kind, expiry) AS n
FROM public.roles r
CROSS JOIN unnest(ARRAY['user', 'group']) AS kind
CROSS JOIN unnest(ARRAY['permanent', 'future', 'now', 'past']) AS expiry;

-- The key must cover both owners so it cannot hide a change on either side of a transfer.
CREATE TEMP TABLE membership_orgs AS
SELECT org_id, label FROM membership_cases
UNION ALL
SELECT moved_org_id, 'moved-' || label FROM membership_cases WHERE moved_org_id IS NOT NULL;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT org_id, pg_temp.id('owner'), label, org_id || '@example.test' FROM membership_orgs;

INSERT INTO public.groups (id, org_id, name)
SELECT pg_temp.id('team-' || label), org_id, label FROM membership_cases WHERE kind = 'group';
INSERT INTO public.group_members (group_id, user_id)
SELECT pg_temp.id('team-' || label), pg_temp.id('actor') FROM membership_cases WHERE kind = 'group';

INSERT INTO public.apps (id, app_id, icon_url, user_id, name, owner_org)
SELECT pg_temp.id('app-' || label), 'test.parity.a' || n, '', pg_temp.id('owner'), label, org_id
FROM membership_cases WHERE scope_type <> 'org';
INSERT INTO public.app_versions (id, app_id, name, owner_org)
SELECT 940000 + n, 'test.parity.a' || n, '1.0.0', org_id
FROM membership_cases WHERE scope_type = 'bundle';
INSERT INTO public.channels (rbac_id, name, app_id, owner_org, created_by)
SELECT pg_temp.id('channel-' || label), label, 'test.parity.a' || n, org_id, pg_temp.id('owner')
FROM membership_cases WHERE scope_type = 'channel';

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, bundle_id, granted_by, expires_at)
SELECT kind, CASE WHEN kind = 'group' THEN pg_temp.id('team-' || label) ELSE pg_temp.id('actor') END,
    role_id, scope_type, org_id,
    CASE WHEN scope_type <> 'org' THEN pg_temp.id('app-' || label) END,
    CASE WHEN scope_type = 'channel' THEN pg_temp.id('channel-' || label) END,
    CASE WHEN scope_type = 'bundle' THEN 940000 + n END,
    pg_temp.id('owner'),
    -- now() is fixed for the transaction, so equality tests the exact expiry boundary.
    CASE expiry
        WHEN 'future' THEN now() + interval '1 day'
        WHEN 'now' THEN now()
        WHEN 'past' THEN now() - interval '1 day'
    END
FROM membership_cases;

-- Keep key scope constant across membership changes. This makes differences
-- in actor visibility observable even for roles that cannot issue keys.
INSERT INTO public.apikeys (id, user_id, key, name, rbac_id)
VALUES (94139, pg_temp.id('actor'), 'list-parity', 'parity', pg_temp.id('key'));
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
SELECT 'apikey', pg_temp.id('key'), (SELECT id FROM public.roles WHERE name = 'org_admin'),
    'org', org_id, pg_temp.id('owner') FROM membership_orgs;

-- Name any missing or extra role in pgTAP's failure output. Keep unknown
-- IDs visible and compare bags, so neither unexpected IDs nor duplicates hide.
GRANT SELECT ON pg_temp.membership_orgs TO anon;
CREATE FUNCTION pg_temp.case_label(p_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT coalesce((SELECT label FROM pg_temp.membership_orgs WHERE org_id = p_id), p_id::text)
$$;

SET LOCAL session_replication_role = origin;
SET LOCAL ROLE anon;
SET LOCAL request.headers = '{"capgkey":"list-parity"}';
SELECT bag_eq(
    'SELECT pg_temp.case_label(org_id) FROM public.get_user_org_ids()',
    'SELECT label FROM pg_temp.membership_orgs',
    'key covers every fixture'
);
SELECT bag_eq(
    'SELECT pg_temp.case_label(gid) FROM public.get_app_list_org_ids()',
    'SELECT pg_temp.case_label(gid) FROM public.get_orgs_v6()',
    'all direct and group roles match v6 for permanent grants and before, at and after expiry'
);

-- Leave bindings at the old org. A group grant contributes both its
-- recorded org and the current app owner. Test each independently.
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE public.apps a SET owner_org = c.moved_org_id
FROM membership_cases c
WHERE c.moved_org_id IS NOT NULL AND a.id = pg_temp.id('app-' || c.label);
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE anon;
SELECT bag_eq(
    'SELECT pg_temp.case_label(gid) FROM public.get_app_list_org_ids()',
    'SELECT pg_temp.case_label(gid) FROM public.get_orgs_v6()',
    'recorded orgs and current owners match v6 after app transfers across all roles'
);

RESET ROLE;
SET LOCAL session_replication_role = replica;
-- Restore the original owners before testing revocation in isolation.
UPDATE public.apps a SET owner_org = c.org_id
FROM membership_cases c
WHERE c.moved_org_id IS NOT NULL AND a.id = pg_temp.id('app-' || c.label);
DELETE FROM public.group_members WHERE user_id = pg_temp.id('actor');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE anon;
SELECT bag_eq(
    'SELECT pg_temp.case_label(gid) FROM public.get_app_list_org_ids()',
    'SELECT pg_temp.case_label(gid) FROM public.get_orgs_v6()',
    'removing group membership with grants still present matches v6'
);

RESET ROLE;
SET LOCAL session_replication_role = replica;
DELETE FROM public.role_bindings WHERE principal_type = 'user' AND principal_id = pg_temp.id('actor');
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE anon;
SELECT is_empty('SELECT gid FROM public.get_orgs_v6()', 'v6 returns no org after the last actor grant is removed');
SELECT is_empty('SELECT gid FROM public.get_app_list_org_ids()', 'the fast path also reaches the empty-set fallback');
SELECT finish();
ROLLBACK;
