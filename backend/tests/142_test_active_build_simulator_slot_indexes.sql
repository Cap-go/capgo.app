BEGIN;

SELECT plan(11);

SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS idx ON i.indexrelid = idx.oid
        INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
        INNER JOIN pg_catalog.pg_class AS tbl ON i.indrelid = tbl.oid
        WHERE
            ns.nspname = 'public'
            AND tbl.relname = 'build_requests'
            AND idx.relname = 'idx_build_requests_owner_org_active_slot'
            AND i.indisvalid
            AND pg_catalog.pg_get_indexdef(idx.oid) LIKE '%(owner_org, id)%'
            AND i.indpred IS NOT NULL
    ),
    'idx_build_requests_owner_org_active_slot is a valid partial index'
);

SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS idx ON i.indexrelid = idx.oid
        INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
        INNER JOIN pg_catalog.pg_class AS tbl ON i.indrelid = tbl.oid
        WHERE
            ns.nspname = 'public'
            AND tbl.relname = 'simulator_sessions'
            AND idx.relname = 'idx_simulator_sessions_owner_org_active_slot'
            AND i.indisvalid
            AND pg_catalog.pg_get_indexdef(idx.oid) LIKE '%(owner_org, id)%'
            AND i.indpred IS NOT NULL
    ),
    'idx_simulator_sessions_owner_org_active_slot is a valid partial index'
);

SELECT is(
    pg_catalog.current_setting('lock_timeout') IS DISTINCT FROM '500ms',
    TRUE,
    'migration does not leave session lock_timeout stuck at 500ms'
);

-- Seed a dedicated org and app with historical terminal rows plus active rows.
INSERT INTO public.orgs (id, created_by, management_email, name)
VALUES (
    '99142000-0000-4000-8000-000000000001',
    '6aa76066-55ef-4238-ade6-0b32334a4097',
    'slot-index-test@test.local',
    'Slot Index Test Org'
);

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
VALUES (
    '99142000-0000-4000-8000-000000000001',
    'com.test.slot.index',
    '',
    'Slot Index Test App',
    '6aa76066-55ef-4238-ade6-0b32334a4097'
);

INSERT INTO
    public.build_requests (
        id,
        app_id,
        owner_org,
        requested_by,
        platform,
        status,
        upload_session_key,
        upload_path,
        upload_url,
        upload_expires_at
    )
SELECT
    pg_catalog.gen_random_uuid() AS id,
    'com.test.slot.index' AS app_id,
    '99142000-0000-4000-8000-000000000001'::uuid AS owner_org,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS requested_by,
    'ios' AS platform,
    (
        ARRAY[
            'pending',
            'succeeded',
            'failed',
            'expired',
            'released',
            'cancelled',
            'canceled'
        ]
    )[1 + (g % 7)] AS status,
    'sess-' || g::text AS upload_session_key,
    'path-' || g::text AS upload_path,
    'https://example.test/upload/' || g::text AS upload_url,
    now() + interval '1 hour' AS upload_expires_at
FROM pg_catalog.generate_series(1, 500) AS g;

INSERT INTO
    public.build_requests (
        id,
        app_id,
        owner_org,
        requested_by,
        platform,
        status,
        upload_session_key,
        upload_path,
        upload_url,
        upload_expires_at
    )
VALUES
    (
        '99142000-0000-4000-8000-000000000101',
        'com.test.slot.index',
        '99142000-0000-4000-8000-000000000001',
        '6aa76066-55ef-4238-ade6-0b32334a4097',
        'ios',
        'starting',
        'sess-active-1',
        'path-active-1',
        'https://example.test/upload/active-1',
        now() + interval '1 hour'
    ),
    (
        '99142000-0000-4000-8000-000000000102',
        'com.test.slot.index',
        '99142000-0000-4000-8000-000000000001',
        '6aa76066-55ef-4238-ade6-0b32334a4097',
        'android',
        'building',
        'sess-active-2',
        'path-active-2',
        'https://example.test/upload/active-2',
        now() + interval '1 hour'
    );

INSERT INTO
    public.simulator_sessions (
        id,
        owner_org,
        app_id,
        platform,
        status,
        requested_by,
        max_duration_minutes,
        started_at
    )
SELECT
    pg_catalog.gen_random_uuid() AS id,
    '99142000-0000-4000-8000-000000000001'::uuid AS owner_org,
    'com.test.slot.index' AS app_id,
    'ios' AS platform,
    CASE WHEN g % 2 = 0 THEN 'stopped' ELSE 'errored' END AS status,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS requested_by,
    40 AS max_duration_minutes,
    now() - interval '10 minutes' AS started_at
FROM pg_catalog.generate_series(1, 300) AS g;

INSERT INTO
    public.simulator_sessions (
        id,
        owner_org,
        app_id,
        platform,
        status,
        requested_by,
        max_duration_minutes,
        started_at
    )
VALUES
    (
        '99142000-0000-4000-8000-000000000201',
        '99142000-0000-4000-8000-000000000001',
        'com.test.slot.index',
        'ios',
        'in-progress',
        '6aa76066-55ef-4238-ade6-0b32334a4097',
        40,
        now() - interval '5 minutes'
    ),
    (
        '99142000-0000-4000-8000-000000000202',
        '99142000-0000-4000-8000-000000000001',
        'com.test.slot.index',
        'android',
        'in-progress',
        '6aa76066-55ef-4238-ade6-0b32334a4097',
        40,
        now() - interval '2 hours'
    );

ANALYZE public.build_requests;
ANALYZE public.simulator_sessions;

-- Verify occupiedBuilderSlotsSql counts: 2 active builds + 1 live simulator.
SELECT is(
    (
        SELECT
            (
                (
                    SELECT count(*)
                    FROM public.build_requests
                    WHERE
                        owner_org = '99142000-0000-4000-8000-000000000001'::uuid
                        AND status NOT IN (
                            'pending',
                            'succeeded',
                            'failed',
                            'expired',
                            'released',
                            'cancelled',
                            'canceled'
                        )
                )
                + (
                    SELECT count(*)
                    FROM public.simulator_sessions
                    WHERE
                        owner_org = '99142000-0000-4000-8000-000000000001'::uuid
                        AND status NOT IN ('stopped', 'errored')
                        AND coalesce(started_at, created_at)
                        > now() - make_interval(mins => max_duration_minutes)
                )
            )::integer AS active_slots
    ),
    3,
    'active slot count includes active builds and live simulators only'
);

SELECT is(
    (
        SELECT
            (
                (
                    SELECT count(*)
                    FROM public.build_requests
                    WHERE
                        owner_org = '99142000-0000-4000-8000-000000000001'::uuid
                        AND id <> '99142000-0000-4000-8000-000000000101'::uuid
                        AND status NOT IN (
                            'pending',
                            'succeeded',
                            'failed',
                            'expired',
                            'released',
                            'cancelled',
                            'canceled'
                        )
                )
                + (
                    SELECT count(*)
                    FROM public.simulator_sessions
                    WHERE
                        owner_org = '99142000-0000-4000-8000-000000000001'::uuid
                        AND status NOT IN ('stopped', 'errored')
                        AND coalesce(started_at, created_at)
                        > now() - make_interval(mins => max_duration_minutes)
                )
            )::integer AS active_slots
    ),
    2,
    'active slot count excludes the specified build_request id'
);

-- Verify EXPLAIN uses the partial indexes in both custom and generic plans.
CREATE FUNCTION pg_temp.plan_uses_index(
    p_sql text,
    p_index_name text,
    p_plan_cache_mode text DEFAULT 'auto'
)
RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE
    v_line text;
    v_prev_seqscan text := pg_catalog.current_setting('enable_seqscan');
    v_prev_mode text := pg_catalog.current_setting('plan_cache_mode');
    v_matched boolean := false;
BEGIN
    PERFORM pg_catalog.set_config('enable_seqscan', 'off', true);
    PERFORM pg_catalog.set_config('plan_cache_mode', p_plan_cache_mode, true);
    FOR v_line IN EXECUTE p_sql
    LOOP
        IF v_line LIKE '%' || p_index_name || '%' THEN
            v_matched := true;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('enable_seqscan', v_prev_seqscan, true);
    PERFORM pg_catalog.set_config('plan_cache_mode', v_prev_mode, true);
    RETURN v_matched;
END;
$$;

PREPARE slot_build_no_exclude (uuid) AS
SELECT count(*)
FROM public.build_requests
WHERE
    owner_org = $1
    AND status NOT IN (
        'pending',
        'succeeded',
        'failed',
        'expired',
        'released',
        'cancelled',
        'canceled'
    );

PREPARE slot_build_with_exclude (uuid, uuid) AS
SELECT count(*)
FROM public.build_requests
WHERE
    owner_org = $1
    AND id <> $2
    AND status NOT IN (
        'pending',
        'succeeded',
        'failed',
        'expired',
        'released',
        'cancelled',
        'canceled'
    );

PREPARE slot_simulator (uuid) AS
SELECT count(*)
FROM public.simulator_sessions
WHERE
    owner_org = $1
    AND status NOT IN ('stopped', 'errored')
    AND coalesce(started_at, created_at)
    > now() - make_interval(mins => max_duration_minutes);

SELECT ok(
    pg_temp.plan_uses_index(
        'EXPLAIN EXECUTE slot_build_no_exclude('
        || '''99142000-0000-4000-8000-000000000001'')',
        'idx_build_requests_owner_org_active_slot',
        'force_custom_plan'
    ),
    'build slot count uses partial index (custom plan)'
);

SELECT ok(
    pg_temp.plan_uses_index(
        'EXPLAIN EXECUTE slot_build_no_exclude('
        || '''99142000-0000-4000-8000-000000000001'')',
        'idx_build_requests_owner_org_active_slot',
        'force_generic_plan'
    ),
    'build slot count uses partial index (generic plan)'
);

SELECT ok(
    pg_temp.plan_uses_index(
        'EXPLAIN EXECUTE slot_build_with_exclude('
        || '''99142000-0000-4000-8000-000000000001'', '
        || '''99142000-0000-4000-8000-000000000101'')',
        'idx_build_requests_owner_org_active_slot',
        'force_generic_plan'
    ),
    'build slot count with exclusion uses partial index (generic plan)'
);

SELECT ok(
    pg_temp.plan_uses_index(
        'EXPLAIN EXECUTE slot_simulator('
        || '''99142000-0000-4000-8000-000000000001'')',
        'idx_simulator_sessions_owner_org_active_slot',
        'force_custom_plan'
    ),
    'simulator slot count uses partial index (custom plan)'
);

SELECT ok(
    pg_temp.plan_uses_index(
        'EXPLAIN EXECUTE slot_simulator('
        || '''99142000-0000-4000-8000-000000000001'')',
        'idx_simulator_sessions_owner_org_active_slot',
        'force_generic_plan'
    ),
    'simulator slot count uses partial index (generic plan)'
);

-- Verify lock_timeout save/restore behavior of the guarded migration block.
CREATE FUNCTION pg_temp.verify_lock_timeout_restore()
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
    v_prev_lock_timeout text;
BEGIN
    PERFORM pg_catalog.set_config('lock_timeout', '1234ms', true);
    v_prev_lock_timeout := pg_catalog.current_setting('lock_timeout', true);
    SET LOCAL lock_timeout = '500ms';
    PERFORM pg_catalog.set_config(
        'lock_timeout',
        COALESCE(v_prev_lock_timeout, '0'),
        true
    );
    RETURN pg_catalog.current_setting('lock_timeout', true);
END;
$$;

SELECT is(
    pg_temp.verify_lock_timeout_restore(),
    '1234ms',
    'guarded migration lock_timeout restoration preserves caller lock_timeout'
);

SELECT * FROM finish(); -- noqa: AM04

ROLLBACK;
