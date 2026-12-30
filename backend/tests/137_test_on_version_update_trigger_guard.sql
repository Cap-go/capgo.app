-- Guard on_version_update trigger so bookkeeping-only updates do not enqueue
-- redundant pgmq messages while all version lifecycle transitions and sweeper
-- retries continue to enqueue identically.
BEGIN;

SELECT plan(23);

INSERT INTO auth.users (id, email)
VALUES ('a1370001-0001-4001-8001-000000000001', 'version-guard@example.com');
INSERT INTO public.users (id, email)
VALUES ('a1370001-0001-4001-8001-000000000001', 'version-guard@example.com')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES
    (
        'b1370001-0001-4001-8001-000000000001',
        'a1370001-0001-4001-8001-000000000001',
        'Guard Source Org',
        'version-guard@example.com'
    ),
    (
        'b1370002-0002-4002-8002-000000000002',
        'a1370001-0001-4001-8001-000000000001',
        'Guard Target Org',
        'version-guard@example.com'
    );

INSERT INTO public.apps (app_id, icon_url, user_id, name, owner_org)
VALUES (
    'com.test.version.guard',
    '',
    'a1370001-0001-4001-8001-000000000001',
    'Version Guard App',
    'b1370001-0001-4001-8001-000000000001'
);

CREATE TEMP TABLE guard_versions (
    tag text PRIMARY KEY,
    id bigint NOT NULL
);

INSERT INTO
    public.app_versions (
        app_id,
        name,
        owner_org,
        storage_provider,
        r2_path,
        checksum,
        manifest_count,
        manifest
    )
VALUES
    (
        'com.test.version.guard',
        '1.0.0',
        'b1370001-0001-4001-8001-000000000001',
        'r2-direct',
        NULL,
        NULL,
        0,
        NULL
    ),
    (
        'com.test.version.guard',
        '1.0.1',
        'b1370001-0001-4001-8001-000000000001',
        'r2',
        'orgs/b1370001-0001-4001-8001-000000000001/'
        || 'apps/com.test.version.guard/1.0.1.zip',
        'bbb222',
        5,
        ARRAY[
            row('index.html', 'a/index.html', 'h1')::public.manifest_entry
        ]
    ),
    (
        'com.test.version.guard',
        '1.0.2',
        'b1370001-0001-4001-8001-000000000001',
        'r2-direct',
        NULL,
        NULL,
        0,
        NULL
    );

INSERT INTO guard_versions (tag, id)
SELECT
    CASE
        WHEN name = '1.0.0' THEN 'main'
        WHEN name = '1.0.1' THEN 'legacy'
        ELSE 'enc'
    END AS tag,
    id
FROM public.app_versions
WHERE app_id = 'com.test.version.guard';

CREATE FUNCTION pg_temp.vid(p_tag text) RETURNS bigint
LANGUAGE sql
SET search_path = ''
AS $$
    SELECT id FROM pg_temp.guard_versions WHERE tag = p_tag
$$;

CREATE FUNCTION pg_temp.queued_count(p_tag text) RETURNS bigint
LANGUAGE sql
SET search_path = ''
AS $$
    SELECT count(*)
    FROM pgmq.q_on_version_update
    WHERE message -> 'payload' -> 'record' ->> 'id' = pg_temp.vid(p_tag)::text
$$;

CREATE FUNCTION pg_temp.clear_queue() RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
    DELETE FROM pgmq.q_on_version_update
    WHERE message -> 'payload' -> 'record' ->> 'app_id' = 'com.test.version.guard'
$$;

-- 1. Trigger exists with a WHEN guard.
SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_trigger AS t
        WHERE
            t.tgrelid = 'public.app_versions'::regclass
            AND t.tgname = 'on_version_update'
            AND NOT t.tgisinternal
            AND t.tgqual IS NOT NULL
    ),
    'on_version_update trigger has a WHEN guard'
);

SELECT pg_temp.clear_queue();

-- 2. Bookkeeping-only updates enqueue 0 messages.
UPDATE public.app_versions
SET manifest_count = 42, updated_at = pg_catalog.now()
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    0::bigint,
    'manifest_count-only update enqueues 0 messages'
);

UPDATE public.app_versions
SET native_packages = ARRAY['{"name":"@capgo/test"}'::jsonb]
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    0::bigint,
    'native_packages-only update enqueues 0 messages'
);

UPDATE public.app_versions
SET comment = 'release note', link = 'https://example.com'
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    0::bigint,
    'comment/link-only update enqueues 0 messages'
);

SELECT set_config('capgo.reclaim_manifest_null', 'on', TRUE);
UPDATE public.app_versions
SET manifest = NULL
WHERE id = pg_temp.vid('legacy');
SELECT set_config('capgo.reclaim_manifest_null', '', TRUE);
SELECT is(
    pg_temp.queued_count('legacy'),
    0::bigint,
    'manifest -> NULL reclaim update enqueues 0 messages'
);

-- owner_org-only update (as in transfer_app) enqueues 0 messages.
SELECT set_config('capgo.allow_owner_org_transfer', 'true', TRUE);
UPDATE public.apps
SET owner_org = 'b1370002-0002-4002-8002-000000000002'
WHERE app_id = 'com.test.version.guard';

UPDATE public.app_versions
SET owner_org = 'b1370002-0002-4002-8002-000000000002'
WHERE app_id = 'com.test.version.guard';
SELECT set_config('capgo.allow_owner_org_transfer', '', TRUE);
SELECT is(
    pg_temp.queued_count('main') + pg_temp.queued_count('legacy'),
    0::bigint,
    'owner_org-only transfer update enqueues 0 messages'
);

-- 3. Guarded column updates still enqueue on_version_update messages.
SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET external_url = 'https://example.com/bundle.zip'
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'external_url change enqueues 1 message'
);

SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET
    r2_path = 'orgs/b1370002-0002-4002-8002-000000000002/'
    || 'apps/com.test.version.guard/1.0.0.zip'
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'r2_path change enqueues 1 message'
);

SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET checksum = 'ccc333'
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'checksum change enqueues 1 message'
);

SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET storage_provider = 'r2'
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'storage_provider change enqueues 1 message'
);

SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET session_key = 'session-key-1'
WHERE id = pg_temp.vid('enc');
SELECT is(
    pg_temp.queued_count('enc'),
    1::bigint,
    'session_key change enqueues 1 message'
);

SELECT pg_temp.clear_queue();
ALTER TABLE public.app_versions
DISABLE TRIGGER enforce_encrypted_bundle_trigger;
UPDATE public.app_versions
SET
    manifest = ARRAY[
        row('app.js', 'a/app.js', 'hash2')::public.manifest_entry
    ]
WHERE id = pg_temp.vid('legacy');
ALTER TABLE public.app_versions
ENABLE TRIGGER enforce_encrypted_bundle_trigger;
SELECT is(
    pg_temp.queued_count('legacy'),
    1::bigint,
    'non-null manifest change enqueues 1 message'
);
SELECT ok(
    NOT (
        (
            SELECT message -> 'payload' -> 'record'
            FROM pgmq.q_on_version_update
            WHERE
                message -> 'payload' -> 'record' ->> 'id'
                = pg_temp.vid('legacy')::text
            ORDER BY msg_id DESC
            LIMIT 1
        ) ? 'manifest'
    ),
    'enqueued message still omits fat manifest column'
);

-- 4. Soft delete, restore, and deleted_at transitions still enqueue.
SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET deleted = TRUE
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'soft delete (deleted = true) enqueues 1 message'
);

-- Finalizing a deleted version's manifest_count -> 0 does NOT self-re-trigger.
SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET manifest_count = 0
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    0::bigint,
    'finalize manifest_count -> 0 does not self-re-trigger'
);

-- Restore (deleted = false) still enqueues.
SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET deleted = FALSE, deleted_at = NULL
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'restore (deleted = false) enqueues 1 message'
);

-- deleted_at-only change still enqueues.
SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET deleted_at = pg_catalog.now()
WHERE id = pg_temp.vid('main');
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'deleted_at change enqueues 1 message'
);

-- 5. Deleted version with pending manifest: sweeper retries enqueue,
-- finalize and owner_org transfer do not.
UPDATE public.app_versions
SET deleted = TRUE, manifest_count = 7
WHERE id = pg_temp.vid('main');

UPDATE public.app_versions
SET deleted = TRUE, manifest_count = 0
WHERE id = pg_temp.vid('legacy');

-- Simulate earlier updated_at (sweeper runs in a later transaction in prod).
ALTER TABLE public.app_versions DISABLE TRIGGER handle_updated_at;
UPDATE public.app_versions
SET updated_at = pg_catalog.now() - interval '5 minutes'
WHERE id IN (pg_temp.vid('main'), pg_temp.vid('legacy'));
ALTER TABLE public.app_versions ENABLE TRIGGER handle_updated_at;

SELECT pg_temp.clear_queue();
SELECT cmp_ok(
    public.sweep_deleted_version_manifests(100),
    '>=',
    2::bigint,
    'sweeper touches deleted rows with pending manifest_count or manifest'
);
SELECT is(
    pg_temp.queued_count('main'),
    1::bigint,
    'sweeper retry enqueues deleted row with manifest_count > 0'
);
SELECT is(
    pg_temp.queued_count('legacy'),
    1::bigint,
    'sweeper retry enqueues deleted row with legacy inline manifest'
);

-- owner_org transfer on deleted rows with pending manifests does not fire.
SELECT pg_temp.clear_queue();
SELECT set_config('capgo.allow_owner_org_transfer', 'true', TRUE);
UPDATE public.apps
SET owner_org = 'b1370001-0001-4001-8001-000000000001'
WHERE app_id = 'com.test.version.guard';

UPDATE public.app_versions
SET owner_org = 'b1370001-0001-4001-8001-000000000001'
WHERE app_id = 'com.test.version.guard';
SELECT set_config('capgo.allow_owner_org_transfer', '', TRUE);
SELECT is(
    pg_temp.queued_count('main') + pg_temp.queued_count('legacy'),
    0::bigint,
    'owner_org transfer on deleted pending-manifest rows enqueues 0 messages'
);

-- Finalizing a deleted legacy row (manifest_count 5 -> 0 while manifest
-- remains non-null) does not self-re-trigger.
ALTER TABLE public.app_versions DISABLE TRIGGER handle_updated_at;
UPDATE public.app_versions
SET manifest_count = 5, updated_at = pg_catalog.now() - interval '5 minutes'
WHERE id = pg_temp.vid('legacy');
ALTER TABLE public.app_versions ENABLE TRIGGER handle_updated_at;

SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET manifest_count = 0
WHERE id = pg_temp.vid('legacy');
SELECT is(
    pg_temp.queued_count('legacy'),
    0::bigint,
    'finalize on legacy inline-manifest row does not self-re-trigger'
);

-- Reclaim (manifest_count 0 -> 1 on deleted row) still enqueues.
ALTER TABLE public.app_versions DISABLE TRIGGER handle_updated_at;
UPDATE public.app_versions
SET updated_at = pg_catalog.now() - interval '5 minutes'
WHERE id = pg_temp.vid('legacy');
ALTER TABLE public.app_versions ENABLE TRIGGER handle_updated_at;

SELECT pg_temp.clear_queue();
UPDATE public.app_versions
SET manifest_count = 1, updated_at = pg_catalog.now()
WHERE id = pg_temp.vid('legacy');
SELECT is(
    pg_temp.queued_count('legacy'),
    1::bigint,
    'reclaim (manifest_count 0 -> 1 on deleted row) enqueues 1 message'
);

SELECT * FROM finish(); -- noqa: AM04
ROLLBACK;
