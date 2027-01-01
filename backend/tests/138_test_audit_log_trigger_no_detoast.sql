-- Verify audit_log_trigger() no-detoast optimization and WHEN guards on all
-- five audited tables (app_versions, apps, channels, orgs, org_users).
BEGIN;

SELECT plan(51);

-- =============================================================================
-- 1. Function security, owner, search_path, and grants
-- =============================================================================
SELECT
    ok(
        (
            SELECT
                pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
                AND p.prosecdef
                AND p.proconfig = ARRAY['search_path=""']
            FROM pg_catalog.pg_proc AS p
            WHERE p.oid = 'public.audit_log_trigger()'::regprocedure
        ),
        'audit_log_trigger() is postgres SECURITY DEFINER with empty'
        || ' search_path'
    );

SELECT
    ok(
        NOT pg_catalog.has_function_privilege(
            'anon', 'public.audit_log_trigger()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'authenticated', 'public.audit_log_trigger()', 'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
            'service_role', 'public.audit_log_trigger()', 'EXECUTE'
        ),
        'audit_log_trigger() execute grant stays restricted to service_role'
    );

-- =============================================================================
-- 2. Trigger split and complete WHEN-clause column coverage invariants
-- =============================================================================
SELECT
    is(
        (
            SELECT count(*)::int
            FROM pg_catalog.pg_trigger AS t
            INNER JOIN pg_catalog.pg_class AS c ON t.tgrelid = c.oid
            INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
            WHERE
                n.nspname = 'public'
                AND NOT t.tgisinternal
                AND t.tgfoid = 'public.audit_log_trigger()'::regprocedure
                AND c.relname IN (
                    'app_versions', 'apps', 'channels', 'orgs', 'org_users'
                )
        ),
        10,
        'all five tables have split INSERT/DELETE and guarded UPDATE triggers'
    );

SELECT
    ok(
        NOT EXISTS (
            SELECT 1
            FROM (
                VALUES
                    (
                        'app_versions',
                        'audit_app_versions_update_trigger',
                        ARRAY[
                            'manifest',
                            'manifest_count',
                            'updated_at',
                            'storage_provider',
                            'r2_path'
                        ]
                    ),
                    (
                        'apps',
                        'audit_apps_update_trigger',
                        ARRAY[
                            'updated_at',
                            'channel_device_count',
                            'manifest_bundle_count',
                            'onboarding'
                        ]
                    ),
                    (
                        'channels',
                        'audit_channels_update_trigger',
                        ARRAY['updated_at']
                    ),
                    (
                        'org_users',
                        'audit_org_users_update_trigger',
                        ARRAY['updated_at']
                    ),
                    (
                        'orgs',
                        'audit_orgs_update_trigger',
                        ARRAY[
                            'updated_at',
                            'stats_updated_at',
                            'stats_refresh_requested_at'
                        ]
                    )
            ) AS spec (table_name, trigger_name, ignored_cols)
            INNER JOIN pg_catalog.pg_class AS c
                ON spec.table_name = c.relname
            INNER JOIN pg_catalog.pg_namespace AS n
                ON c.relnamespace = n.oid AND n.nspname = 'public'
            INNER JOIN pg_catalog.pg_trigger AS t
                ON
                    c.oid = t.tgrelid
                    AND spec.trigger_name = t.tgname
                    AND NOT t.tgisinternal
            INNER JOIN pg_catalog.pg_attribute AS a
                ON
                    c.oid = a.attrelid
                    AND a.attnum > 0
                    AND NOT a.attisdropped
                    AND NOT (a.attname = any(spec.ignored_cols))
            WHERE
                NOT (
                    pg_catalog.pg_get_triggerdef(t.oid)
                    ~ (
                        'old\.'
                        || pg_catalog.quote_ident(a.attname)
                        || '\)?(::text)? IS DISTINCT FROM \(?new\.'
                        || pg_catalog.quote_ident(a.attname)
                        || '([^a-z0-9_]|$)'
                    )
                )
        ),
        'every audited column of all five tables is guarded in WHEN'
    );

SELECT
    ok(
        (
            SELECT
                pg_catalog.strpos(trig.def, 'old.manifest ') = 0
                AND pg_catalog.strpos(trig.def, 'old.manifest_count') = 0
                AND pg_catalog.strpos(trig.def, 'old.updated_at') = 0
                AND pg_catalog.strpos(trig.def, 'old.storage_provider') = 0
                AND pg_catalog.strpos(trig.def, 'old.r2_path') = 0
            FROM (
                SELECT pg_catalog.pg_get_triggerdef(t.oid) AS def
                FROM pg_catalog.pg_trigger AS t
                INNER JOIN pg_catalog.pg_class AS c ON t.tgrelid = c.oid
                INNER JOIN
                    pg_catalog.pg_namespace AS n
                    ON c.relnamespace = n.oid
                WHERE
                    n.nspname = 'public'
                    AND c.relname = 'app_versions'
                    AND t.tgname = 'audit_app_versions_update_trigger'
            ) AS trig
        ),
        'audit_app_versions_update_trigger WHEN never touches ignored columns'
    );

-- =============================================================================
-- Shared fixtures (synthetic fake identifiers only)
-- =============================================================================
CREATE TEMP TABLE fx (
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    customer_id text NOT NULL,
    app_id text NOT NULL,
    channel_id bigint,
    org_user_id bigint,
    version_id bigint,
    r2_direct_version_id bigint,
    expected_json jsonb
) ON COMMIT DROP;

INSERT INTO fx (org_id, user_id, customer_id, app_id)
VALUES (
    gen_random_uuid(),
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid,
    'cus_example_nodetoast_' || substr(gen_random_uuid()::text, 1, 8),
    'com.example.audit.nodetoast'
);

INSERT INTO public.stripe_info (customer_id, status, product_id, trial_at)
SELECT
    customer_id,
    'succeeded'::public.stripe_status AS status,
    'prod_LQIregjtNduh4q' AS product_id,
    now() + interval '1 day' AS trial_at
FROM fx;

INSERT INTO public.orgs (id, created_by, name, management_email, customer_id)
SELECT
    org_id,
    user_id,
    'No-Detoast Test Org' AS org_name,
    'audit-nodetoast@example.com' AS mgmt_email,
    customer_id
FROM fx;

-- =============================================================================
-- 3. orgs: INSERT, ignored updates, audited UPDATE (incl. onboarding)
-- =============================================================================
SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'INSERT'
        ),
        1,
        'orgs INSERT creates one audit log row'
    );

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'INSERT'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(o)
            FROM public.orgs AS o
            INNER JOIN fx ON o.id = fx.org_id
        ),
        'orgs INSERT new_record matches to_jsonb(row) byte-for-byte'
    );

UPDATE public.orgs AS o
SET
    stats_updated_at = now(),
    stats_refresh_requested_at = now(),
    updated_at = now()
FROM fx
WHERE o.id = fx.org_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'UPDATE'
        ),
        0,
        'orgs ignored-column update creates zero audit log rows'
    );

UPDATE public.orgs AS o
SET name = o.name
FROM fx
WHERE o.id = fx.org_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'UPDATE'
        ),
        1,
        'orgs exact no-op update preserves main parity with one audit row'
    );

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        NULL::text[],
        'orgs exact no-op update records NULL changed_fields'
    );

UPDATE public.orgs AS o
SET
    name = 'No-Detoast Test Org Renamed',
    onboarding = '{"intent":"ota"}'::jsonb
FROM fx
WHERE o.id = fx.org_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['name', 'onboarding']::text[],
        'orgs audited UPDATE records exact changed_fields incl. onboarding'
    );

-- =============================================================================
-- 4. apps: INSERT, ignored updates, audited UPDATE
-- =============================================================================
INSERT INTO public.apps (app_id, name, icon_url, owner_org, user_id)
SELECT
    app_id,
    'No-Detoast App' AS app_name,
    '' AS icon,
    org_id,
    user_id
FROM fx;

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'INSERT'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(ap)
            FROM public.apps AS ap
            INNER JOIN fx ON ap.app_id = fx.app_id
        ),
        'apps INSERT new_record matches to_jsonb(row) byte-for-byte'
    );

-- Counters-only update (with updated_at bumped from NULL -> now()) is ignored
UPDATE public.apps AS ap
SET
    channel_device_count = ap.channel_device_count + 5,
    manifest_bundle_count = ap.manifest_bundle_count + 2
FROM fx
WHERE ap.app_id = fx.app_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
        ),
        0,
        'apps counters-only update creates zero audit rows'
    );

-- Onboarding-only update is ignored
UPDATE public.apps AS ap
SET onboarding = '{"setup":{"outcome":"in_progress"}}'::jsonb
FROM fx
WHERE ap.app_id = fx.app_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
        ),
        0,
        'apps onboarding-only update creates zero audit rows'
    );

-- Mixed counters + onboarding update still writes an audit row like main
UPDATE public.apps AS ap
SET
    channel_device_count = ap.channel_device_count + 1,
    onboarding = '{"setup":{"outcome":"completed"}}'::jsonb
FROM fx
WHERE ap.app_id = fx.app_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
        ),
        1,
        'apps mixed counter and onboarding update creates one audit row'
    );

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['onboarding', 'channel_device_count']::text[],
        'apps mixed counter and onboarding update records exact changed_fields'
    );

-- Exact no-op update in same transaction (updated_at already = now()) audits
UPDATE public.apps AS ap
SET name = ap.name
FROM fx
WHERE ap.app_id = fx.app_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
        ),
        2,
        'apps exact no-op update preserves main parity with one audit row'
    );

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        NULL::text[],
        'apps exact no-op update records NULL changed_fields'
    );

UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(ap)
    FROM public.apps AS ap
    WHERE ap.app_id = fx.app_id
);

UPDATE public.apps AS ap
SET name = 'No-Detoast App Renamed', retention = 123456
FROM fx
WHERE ap.app_id = fx.app_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['name', 'retention']::text[],
        'apps audited UPDATE records exact jsonb-ordered changed_fields'
    );

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'apps audited UPDATE old_record matches pre-update to_jsonb(row)'
    );

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(ap)
            FROM public.apps AS ap
            INNER JOIN fx ON ap.app_id = fx.app_id
        ),
        'apps audited UPDATE new_record matches post-update to_jsonb(row)'
    );

-- =============================================================================
-- 5. app_versions: INSERT, ignored updates, audited updates, DELETE
-- =============================================================================
WITH ins AS (
    INSERT INTO
        public.app_versions (
            app_id,
            name,
            owner_org,
            user_id,
            storage_provider,
            comment,
            r2_path,
            manifest,
            manifest_count,
            native_packages
        )
    SELECT
        fx.app_id,
        '1.0.0' AS version_name,
        fx.org_id,
        fx.user_id,
        'r2' AS provider,
        'initial' AS init_comment,
        'orgs/'
        || fx.org_id::text
        || '/apps/'
        || fx.app_id
        || '/1.0.0.zip' AS zip_path,
        ARRAY[
            row(
                'index.html',
                'orgs/'
                || fx.org_id::text
                || '/apps/'
                || fx.app_id
                || '/delta/h1.html',
                'h1'
            )::public.manifest_entry,
            row(
                'main.js',
                'orgs/'
                || fx.org_id::text
                || '/apps/'
                || fx.app_id
                || '/delta/h2.js',
                'h2'
            )::public.manifest_entry
        ] AS manifest_entries,
        2 AS m_count,
        ARRAY['{"name":"@capgo/demo"}'::jsonb] AS pkgs
    FROM fx
    RETURNING id
)

UPDATE fx SET version_id = (SELECT id FROM ins);

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'INSERT'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(v) - ARRAY['manifest', 'native_packages']
            FROM public.app_versions AS v
            INNER JOIN fx ON v.id = fx.version_id
        ),
        'app_versions INSERT new_record matches stripped to_jsonb(row)'
    );

SELECT
    ok(
        (
            SELECT
                a.old_record IS NULL
                AND a.changed_fields IS NULL
                AND NOT (a.new_record ? 'manifest')
                AND NOT (a.new_record ? 'native_packages')
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'INSERT'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        'app_versions INSERT strips manifest and native_packages completely'
    );

-- Ignored-column and exact no-op updates on app_versions
UPDATE public.app_versions AS v
SET updated_at = now() + interval '5 seconds', manifest_count = 2
FROM fx
WHERE v.id = fx.version_id;

UPDATE public.app_versions AS v
SET comment = v.comment
FROM fx
WHERE v.id = fx.version_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
        ),
        0,
        'app_versions ignored and no-op updates create zero audit rows'
    );

-- Audited UPDATE with untouched manifest (must not add manifest to changes)
UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(v) - ARRAY['manifest', 'native_packages']
    FROM public.app_versions AS v
    WHERE v.id = fx.version_id
);

UPDATE public.app_versions AS v
SET comment = 'audited-comment'
FROM fx
WHERE v.id = fx.version_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['comment']::text[],
        'app_versions audited UPDATE with untouched manifest tracks comment'
    );

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'app_versions audited UPDATE old_record matches stripped pre-update row'
    );

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(v) - ARRAY['manifest', 'native_packages']
            FROM public.app_versions AS v
            INNER JOIN fx ON v.id = fx.version_id
        ),
        'app_versions audited UPDATE new_record matches stripped row'
    );

-- Migrate manifest entries to public.manifest so clearing manifest is allowed
INSERT INTO public.manifest (app_version_id, file_name, s3_path, file_hash)
SELECT
    fx.version_id,
    'index.html' AS fname,
    'orgs/'
    || fx.org_id::text
    || '/apps/'
    || fx.app_id
    || '/delta/h1.html' AS file_path,
    'h1' AS fhash
FROM fx
UNION ALL
SELECT
    fx.version_id,
    'main.js' AS fname,
    'orgs/'
    || fx.org_id::text
    || '/apps/'
    || fx.app_id
    || '/delta/h2.js' AS file_path,
    'h2' AS fhash
FROM fx;

-- Audited UPDATE clearing manifest keeps manifest in changed_fields
UPDATE public.app_versions AS v
SET comment = 'after-clear', manifest = NULL, manifest_count = 3
FROM fx
WHERE v.id = fx.version_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['comment', 'manifest', 'manifest_count']::text[],
        'app_versions UPDATE clearing manifest keeps manifest in changed_fields'
    );

SELECT
    ok(
        (
            SELECT
                NOT (a.old_record ? 'manifest')
                AND NOT (a.old_record ? 'native_packages')
                AND NOT (a.new_record ? 'manifest')
                AND NOT (a.new_record ? 'native_packages')
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        'app_versions UPDATE clearing manifest strips fat keys from payloads'
    );

-- r2-direct bookkeeping (r2_path + storage_provider) and native_packages UPDATE
WITH ins AS (
    INSERT INTO
        public.app_versions (
            app_id,
            name,
            owner_org,
            user_id,
            storage_provider
        )
    SELECT
        fx.app_id,
        '1.0.1' AS version_name,
        fx.org_id,
        fx.user_id,
        'r2-direct' AS provider
    FROM fx
    RETURNING id
)

UPDATE fx SET r2_direct_version_id = (SELECT id FROM ins);

UPDATE public.app_versions AS v
SET
    r2_path = 'orgs/'
    || fx.org_id::text
    || '/apps/'
    || fx.app_id
    || '/1.0.1.zip',
    updated_at = now() + interval '1 second'
FROM fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
        ),
        0,
        'app_versions r2_path bookkeeping UPDATE creates zero audit rows'
    );

-- NULL -> ARRAY[NULL::jsonb] is audited; ARRAY[NULL::jsonb] ->
-- ARRAY['null'::jsonb] has identical to_jsonb() ([null]) and must be skipped.
UPDATE public.app_versions AS v
SET native_packages = ARRAY[NULL::jsonb]
FROM fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['native_packages']::text[],
        'app_versions NULL to SQL-NULL jsonb array is audited'
    );

UPDATE public.app_versions AS v
SET native_packages = ARRAY['null'::jsonb]
FROM fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
        ),
        1,
        'app_versions SQL-NULL element to JSON null element adds no audit row'
    );

UPDATE public.app_versions AS v
SET native_packages = ARRAY['{"name":"@capgo/updated"}'::jsonb]
FROM fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['native_packages']::text[],
        'app_versions native_packages-only UPDATE is audited properly'
    );

-- Lower-bound-only array change produces identical to_jsonb() and must skip.
UPDATE public.app_versions AS v
SET native_packages = '[2:2]={"{\"name\":\"@capgo/updated\"}"}'::jsonb[]
FROM fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
        ),
        2,
        'app_versions lower-bound-only native_packages change adds no audit row'
    );

UPDATE public.app_versions AS v
SET storage_provider = 'r2', updated_at = now() + interval '2 seconds'
FROM fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'UPDATE'
        ),
        2,
        'app_versions storage_provider finalize adds no extra audit row'
    );

-- DELETE on app_versions with non-NULL native_packages
UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(v) - ARRAY['manifest', 'native_packages']
    FROM public.app_versions AS v
    WHERE v.id = fx.r2_direct_version_id
);

DELETE FROM public.app_versions AS v
USING fx
WHERE v.id = fx.r2_direct_version_id;

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'DELETE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'app_versions DELETE old_record matches stripped to_jsonb(row)'
    );

SELECT
    ok(
        (
            SELECT
                a.new_record IS NULL
                AND a.changed_fields IS NULL
                AND NOT (a.old_record ? 'manifest')
                AND NOT (a.old_record ? 'native_packages')
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.r2_direct_version_id::text
            WHERE a.table_name = 'app_versions' AND a.operation = 'DELETE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        'app_versions DELETE has NULL new_record/changed_fields and no fat keys'
    );

-- =============================================================================
-- 6. channels: INSERT, ignored UPDATE, audited UPDATE, DELETE
-- =============================================================================
WITH ins AS (
    INSERT INTO
        public.channels (name, app_id, owner_org, created_by, updated_at)
    SELECT
        'staging' AS ch_name,
        fx.app_id,
        fx.org_id,
        fx.user_id,
        now() - interval '1 minute' AS initial_updated_at
    FROM fx
    RETURNING id
)

UPDATE fx SET channel_id = (SELECT id FROM ins);

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.channel_id::text
            WHERE a.table_name = 'channels' AND a.operation = 'INSERT'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(ch)
            FROM public.channels AS ch
            INNER JOIN fx ON ch.id = fx.channel_id
        ),
        'channels INSERT new_record matches to_jsonb(row) byte-for-byte'
    );

-- moddatetime advances updated_at from now() - 1 minute to now() -> ignored
UPDATE public.channels AS ch
SET name = ch.name
FROM fx
WHERE ch.id = fx.channel_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.channel_id::text
            WHERE a.table_name = 'channels' AND a.operation = 'UPDATE'
        ),
        0,
        'channels updated_at-only update creates zero audit rows'
    );

-- Second no-op in same transaction leaves updated_at unchanged -> audited
UPDATE public.channels AS ch
SET name = ch.name
FROM fx
WHERE ch.id = fx.channel_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.channel_id::text
            WHERE a.table_name = 'channels' AND a.operation = 'UPDATE'
        ),
        1,
        'channels exact no-op update preserves main parity with one audit row'
    );

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.channel_id::text
            WHERE a.table_name = 'channels' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        NULL::text[],
        'channels exact no-op update records NULL changed_fields'
    );

UPDATE public.channels AS ch
SET name = 'staging-v2', public = TRUE
FROM fx
WHERE ch.id = fx.channel_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.channel_id::text
            WHERE a.table_name = 'channels' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['name', 'public']::text[],
        'channels audited UPDATE records exact jsonb-ordered changed_fields'
    );

UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(ch)
    FROM public.channels AS ch
    WHERE ch.id = fx.channel_id
);

DELETE FROM public.channels AS ch
USING fx
WHERE ch.id = fx.channel_id;

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.channel_id::text
            WHERE a.table_name = 'channels' AND a.operation = 'DELETE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'channels DELETE old_record matches to_jsonb(row) byte-for-byte'
    );

-- =============================================================================
-- 7. org_users: INSERT, ignored UPDATE, audited UPDATE, DELETE
-- =============================================================================
-- Keep a second org_user with org_super_admin binding so deleting the first
-- org_user does not trigger check_if_org_can_exist() to cascade-delete the org.
INSERT INTO public.org_users (user_id, org_id, rbac_role_name)
SELECT
    'c591b04e-cf29-4945-b9a0-776d0672061a'::uuid AS keeper_user_id,
    fx.org_id,
    'org_super_admin' AS role_name
FROM fx;

INSERT INTO
    public.role_bindings (
        principal_type, principal_id, role_id, scope_type, org_id, granted_by
    )
SELECT
    'user' AS principal_type,
    'c591b04e-cf29-4945-b9a0-776d0672061a'::uuid AS principal_id,
    r.id AS role_id,
    'org' AS scope_type,
    fx.org_id,
    fx.user_id
FROM fx
INNER JOIN public.roles AS r ON r.name = 'org_super_admin'
ORDER BY r.id
LIMIT 1;

WITH ins AS (
    INSERT INTO
        public.org_users (user_id, org_id, rbac_role_name, updated_at)
    SELECT
        fx.user_id,
        fx.org_id,
        'org_member' AS role_name,
        now() - interval '1 minute' AS initial_updated_at
    FROM fx
    RETURNING id
)

UPDATE fx SET org_user_id = (SELECT id FROM ins);

SELECT
    is(
        (
            SELECT a.new_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_user_id::text
            WHERE a.table_name = 'org_users' AND a.operation = 'INSERT'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (
            SELECT pg_catalog.to_jsonb(ou)
            FROM public.org_users AS ou
            INNER JOIN fx ON ou.id = fx.org_user_id
        ),
        'org_users INSERT new_record matches to_jsonb(row) byte-for-byte'
    );

-- moddatetime advances updated_at from now() - 1 minute to now() -> ignored
UPDATE public.org_users AS ou
SET rbac_role_name = ou.rbac_role_name
FROM fx
WHERE ou.id = fx.org_user_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_user_id::text
            WHERE a.table_name = 'org_users' AND a.operation = 'UPDATE'
        ),
        0,
        'org_users updated_at-only update creates zero audit rows'
    );

-- Second no-op in same transaction leaves updated_at unchanged -> audited
UPDATE public.org_users AS ou
SET rbac_role_name = ou.rbac_role_name
FROM fx
WHERE ou.id = fx.org_user_id;

SELECT
    is(
        (
            SELECT count(*)::int
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_user_id::text
            WHERE a.table_name = 'org_users' AND a.operation = 'UPDATE'
        ),
        1,
        'org_users exact no-op update preserves main parity with one audit row'
    );

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_user_id::text
            WHERE a.table_name = 'org_users' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        NULL::text[],
        'org_users exact no-op update records NULL changed_fields'
    );

UPDATE public.org_users AS ou
SET rbac_role_name = 'org_admin'
FROM fx
WHERE ou.id = fx.org_user_id;

SELECT
    is(
        (
            SELECT a.changed_fields
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_user_id::text
            WHERE a.table_name = 'org_users' AND a.operation = 'UPDATE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        ARRAY['rbac_role_name']::text[],
        'org_users audited UPDATE records exact changed_fields'
    );

UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(ou)
    FROM public.org_users AS ou
    WHERE ou.id = fx.org_user_id
);

DELETE FROM public.org_users AS ou
USING fx
WHERE ou.id = fx.org_user_id;

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_user_id::text
            WHERE a.table_name = 'org_users' AND a.operation = 'DELETE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'org_users DELETE old_record matches to_jsonb(row) byte-for-byte'
    );

-- =============================================================================
-- 8. apps & orgs DELETE parity
-- =============================================================================
DELETE FROM public.manifest AS m
USING fx
WHERE m.app_version_id = fx.version_id;

DELETE FROM public.app_versions AS v
USING fx
WHERE v.id = fx.version_id;

UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(ap)
    FROM public.apps AS ap
    WHERE ap.app_id = fx.app_id
);

DELETE FROM public.apps AS ap
USING fx
WHERE ap.app_id = fx.app_id;

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.app_id
            WHERE a.table_name = 'apps' AND a.operation = 'DELETE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'apps DELETE old_record matches to_jsonb(row) byte-for-byte'
    );

UPDATE fx
SET expected_json = (
    SELECT pg_catalog.to_jsonb(o)
    FROM public.orgs AS o
    WHERE o.id = fx.org_id
);

DELETE FROM public.orgs AS o
USING fx
WHERE o.id = fx.org_id;

SELECT
    is(
        (
            SELECT a.old_record
            FROM public.audit_logs AS a
            INNER JOIN fx ON a.record_id = fx.org_id::text
            WHERE a.table_name = 'orgs' AND a.operation = 'DELETE'
            ORDER BY a.id DESC
            LIMIT 1
        ),
        (SELECT expected_json FROM fx),
        'orgs DELETE old_record matches to_jsonb(row) byte-for-byte'
    );

SELECT finish();

ROLLBACK;
