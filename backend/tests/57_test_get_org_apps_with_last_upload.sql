BEGIN;

SELECT plan(14);

-- get_org_apps_with_last_upload returns one org's apps with a derived last_upload_at,
-- checks app and bundle visibility explicitly (SECURITY DEFINER), and owns search/sort/pagination/total_count in SQL.

-- Demo org owns exactly one app (com.demo.app) in seed data.
-- last_version = '1.0.0' which maps to seeded app_versions id=3.

-- ---------------------------------------------------------------------------
-- Authenticated org member sees their org's app with the correct last_upload_at
-- ---------------------------------------------------------------------------
SELECT tests.authenticate_as('test_user');

SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid)),
    1::bigint,
    'returns the single app owned by the demo org'
);

SELECT is(
    (SELECT app_id FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid)),
    'com.demo.app'::character varying,
    'returns the expected app_id'
);

-- last_upload_at must equal the created_at of the bundle matching last_version (id=3),
-- NOT apps.updated_at.
SELECT is(
    (SELECT last_upload_at FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid)),
    (SELECT created_at FROM public.app_versions WHERE id = 3),
    'last_upload_at is the matching bundle created_at, not apps.updated_at'
);

SELECT is(
    (SELECT total_count FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid)),
    1::bigint,
    'total_count reflects the full filtered set'
);

-- ---------------------------------------------------------------------------
-- Search filter
-- ---------------------------------------------------------------------------
SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid, 'com.demo')),
    1::bigint,
    'search matches by app_id substring'
);

SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid, 'no-such-app-xyz')),
    0::bigint,
    'search with no match returns no rows'
);

SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid, 'Demo')),
    1::bigint,
    'search matches by name substring (case-insensitive)'
);

-- ---------------------------------------------------------------------------
-- Pagination: limit/offset are honored, total_count stays constant
-- ---------------------------------------------------------------------------
SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid, NULL, 'last_upload_at', true, 10, 1)),
    0::bigint,
    'offset beyond the first page returns no rows for a single-app org'
);

-- ---------------------------------------------------------------------------
-- Org isolation: a member of the demo org cannot see another org's apps
-- ---------------------------------------------------------------------------
SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'::uuid)),
    0::bigint,
    'caller cannot list apps of an org they do not belong to'
);

SELECT tests.clear_authentication();

-- ---------------------------------------------------------------------------
-- Anonymous (no auth, no api key) sees nothing
-- ---------------------------------------------------------------------------
SELECT set_config('request.headers', '{}', true);

SELECT is(
    (SELECT count(*) FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8'::uuid)),
    0::bigint,
    'anonymous caller without auth or api key sees no apps'
);

-- ---------------------------------------------------------------------------
-- Admin (super_admin via seed) of the demo-admin org sees its own app
-- ---------------------------------------------------------------------------
SELECT tests.authenticate_as('test_admin');

SELECT is(
    (SELECT app_id FROM public.get_org_apps_with_last_upload(
        '22dbad8a-b885-4309-9b3b-a09f8460fb6d'::uuid)),
    'com.demoadmin.app'::character varying,
    'admin org member lists their own org app'
);

SELECT tests.clear_authentication();

-- Give one reader different permissions per app. Skip write-side triggers so
-- the fixtures keep their explicit last_version, including stale references.
RESET ROLE;
SET LOCAL session_replication_role = replica;

INSERT INTO public.roles (name, scope_type) VALUES
    ('upload_test_app_only', 'app'), ('upload_test_bundles_only', 'app');
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r JOIN public.permissions p ON
    (r.name = 'upload_test_app_only' AND p.key = 'app.read')
    OR (r.name = 'upload_test_bundles_only' AND p.key = 'app.read_bundles');

INSERT INTO public.apps (app_id, name, icon_url, owner_org, last_version)
SELECT 'com.upload.' || slug, label, '', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', version
FROM (VALUES
    ('older', 'Release A', '1.0.0'),
    ('newer', 'Release B', '1.0.0'),
    ('private', 'Release C', '1.0.0'),
    ('hidden', 'Release D', '1.0.0'),
    ('deleted', 'Deleted', '1.0.0'),
    ('unset', 'Unset', NULL)
) AS fixture(slug, label, version);

INSERT INTO public.app_versions (app_id, owner_org, name, created_at, deleted)
SELECT app_id, owner_org, '1.0.0',
    CASE app_id WHEN 'com.upload.older' THEN '2026-01-01'::timestamptz ELSE '2026-01-02'::timestamptz END,
    app_id = 'com.upload.deleted'
FROM public.apps WHERE app_id LIKE 'com.upload.%';

INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by)
SELECT 'user', md5('upload-test-reader')::uuid, r.id, 'app', a.owner_org, a.id, md5('upload-test-granter')::uuid
FROM public.apps a
JOIN public.roles r ON r.name = CASE a.app_id
    WHEN 'com.upload.private' THEN 'upload_test_app_only'
    WHEN 'com.upload.hidden' THEN 'upload_test_bundles_only'
    ELSE 'app_reader' END
WHERE a.app_id LIKE 'com.upload.%' OR a.app_id = 'com.demoadmin.app';

SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', md5('upload-test-reader')::uuid::text, true);

SELECT results_eq(
    $$SELECT app_id::text, last_upload_at FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8')$$,
    $$VALUES ('com.upload.newer', '2026-01-02'::timestamptz),
             ('com.upload.older', '2026-01-01'::timestamptz),
             ('com.upload.deleted', NULL),
             ('com.upload.private', NULL),
             ('com.upload.unset', NULL)$$,
    'only readable apps in this org appear, with unreadable, deleted and unset uploads last'
);

SELECT results_eq(
    $$SELECT app_id::text, total_count FROM public.get_org_apps_with_last_upload(
        '046a36ac-e03c-4590-9257-bd6c9dba9ee8', ' release ', 'last_upload_at', false, 1, 1)$$,
    $$VALUES ('com.upload.newer', 3::bigint)$$,
    'ascending upload sort and offset use the filtered set, including the app without bundle access'
);

SELECT is(
    (SELECT app_id FROM public.get_org_apps_with_last_upload('22dbad8a-b885-4309-9b3b-a09f8460fb6d')),
    'com.demoadmin.app'::character varying,
    'the same reader can list the other app only under its own org'
);

SELECT * FROM finish();

ROLLBACK;
