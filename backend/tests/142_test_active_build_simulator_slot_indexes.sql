BEGIN;

SELECT plan(17);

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
            AND pg_catalog.pg_get_indexdef(idx.oid)
            LIKE '%(owner_org, id) '
            || 'INCLUDE (started_at, created_at, max_duration_minutes)%'
            AND pg_catalog.pg_get_expr(i.indpred, i.indrelid)
            = pg_catalog.pg_get_expr(
                (
                    SELECT ei.indpred
                    FROM pg_catalog.pg_index AS ei
                    INNER JOIN pg_catalog.pg_class AS eidx
                        ON ei.indexrelid = eidx.oid
                    INNER JOIN pg_catalog.pg_namespace AS ens
                        ON eidx.relnamespace = ens.oid
                    WHERE
                        ens.nspname = 'public'
                        AND eidx.relname = 'simulator_sessions_owner_active_idx'
                ),
                i.indrelid
            )
    ),
    'idx_simulator_sessions_owner_org_active_slot is a valid covering index'
);

-- Execute the actual migration under a custom caller lock_timeout and verify
-- steady-state execution restores it and acquires no blocking table locks.
SET LOCAL lock_timeout = '1234ms';
\ir ../migrations/20261230154000_active_build_and_simulator_slot_indexes.sql

SELECT is(
    pg_catalog.current_setting('lock_timeout'),
    '1234ms',
    'running the migration preserves caller lock_timeout in steady state'
);

SELECT is(
    (
        SELECT count(*)
        FROM pg_catalog.pg_locks AS l
        WHERE
            l.pid = pg_catalog.pg_backend_pid()
            AND l.relation IN (
                'public.build_requests'::regclass,
                'public.simulator_sessions'::regclass
            )
            AND l.mode IN ('ShareLock', 'AccessExclusiveLock')
    ),
    0::bigint,
    'steady-state migration takes no ShareLock or AccessExclusiveLock'
);

SET LOCAL lock_timeout = '0';

-- Seed a target org plus 20 peer orgs with historical terminal rows and active
-- rows so owner_org is selective among active sessions.
INSERT INTO public.orgs (id, created_by, management_email, name)
VALUES (
    '99142000-0000-4000-8000-000000000001',
    '6aa76066-55ef-4238-ade6-0b32334a4097',
    'slot-index-test@test.local',
    'Slot Index Test Org'
);

INSERT INTO public.orgs (id, created_by, management_email, name)
SELECT
    (
        '99142000-0000-4000-8000-0000000000' || lpad((10 + g)::text, 2, '0')
    )::uuid AS id,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS created_by,
    'slot-index-other-' || g::text || '@test.local' AS management_email,
    'Slot Index Other Org ' || g::text AS org_name
FROM pg_catalog.generate_series(1, 20) AS g;

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
VALUES (
    '99142000-0000-4000-8000-000000000001',
    'com.test.slot.index',
    '',
    'Slot Index Test App',
    '6aa76066-55ef-4238-ade6-0b32334a4097'
);

INSERT INTO public.apps (owner_org, app_id, icon_url, name, user_id)
SELECT
    (
        '99142000-0000-4000-8000-0000000000' || lpad((10 + g)::text, 2, '0')
    )::uuid AS owner_org,
    'com.test.slot.other.' || g::text AS app_id,
    '' AS icon_url,
    'Slot Index Other App ' || g::text AS app_name,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id
FROM pg_catalog.generate_series(1, 20) AS g;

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
FROM pg_catalog.generate_series(1, 200) AS g;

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
    (
        '99142000-0000-4000-8000-0000000000'
        || lpad((10 + (1 + (g % 20)))::text, 2, '0')
    )::uuid AS owner_org,
    'com.test.slot.other.' || (1 + (g % 20))::text AS app_id,
    'ios' AS platform,
    CASE WHEN g % 2 = 0 THEN 'stopped' ELSE 'errored' END AS status,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS requested_by,
    40 AS max_duration_minutes,
    now() - interval '10 minutes' AS started_at
FROM pg_catalog.generate_series(1, 2000) AS g;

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
    (
        '99142000-0000-4000-8000-0000000000'
        || lpad((10 + g)::text, 2, '0')
    )::uuid AS owner_org,
    'com.test.slot.other.' || g::text AS app_id,
    'ios' AS platform,
    'in-progress' AS status,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS requested_by,
    40 AS max_duration_minutes,
    now() - interval '5 minutes' AS started_at
FROM pg_catalog.generate_series(1, 20) AS g;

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
                        AND status IN (
                            'new',
                            'queued',
                            'starting',
                            'in-progress'
                        )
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
                        AND status IN (
                            'new',
                            'queued',
                            'starting',
                            'in-progress'
                        )
                        AND coalesce(started_at, created_at)
                        > now() - make_interval(mins => max_duration_minutes)
                )
            )::integer AS active_slots
    ),
    2,
    'active slot count excludes the specified build_request id'
);

-- Verify EXPLAIN uses the partial indexes in both custom and generic plans.
CREATE FUNCTION pg_temp.plan_matches(
    p_sql text,
    p_required_pattern text,
    p_forbidden_pattern text DEFAULT 'Seq Scan',
    p_plan_cache_mode text DEFAULT 'auto',
    p_disable_bitmapscan boolean DEFAULT FALSE
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_line text;
    v_prev_seqscan text := pg_catalog.current_setting('enable_seqscan');
    v_prev_bitmap text := pg_catalog.current_setting('enable_bitmapscan');
    v_prev_mode text := pg_catalog.current_setting('plan_cache_mode');
    v_has_required boolean := false;
    v_has_forbidden boolean := false;
BEGIN
    PERFORM pg_catalog.set_config('enable_seqscan', 'on', true);
    IF p_disable_bitmapscan THEN
        PERFORM pg_catalog.set_config('enable_bitmapscan', 'off', true);
    ELSE
        PERFORM pg_catalog.set_config('enable_bitmapscan', 'on', true);
    END IF;
    PERFORM pg_catalog.set_config('plan_cache_mode', p_plan_cache_mode, true);
    FOR v_line IN EXECUTE p_sql
    LOOP
        IF v_line LIKE p_required_pattern THEN
            v_has_required := true;
        END IF;
        IF p_forbidden_pattern IS NOT NULL
            AND v_line LIKE '%' || p_forbidden_pattern || '%'
        THEN
            v_has_forbidden := true;
        END IF;
    END LOOP;
    PERFORM pg_catalog.set_config('enable_seqscan', v_prev_seqscan, true);
    PERFORM pg_catalog.set_config('enable_bitmapscan', v_prev_bitmap, true);
    PERFORM pg_catalog.set_config('plan_cache_mode', v_prev_mode, true);
    RETURN v_has_required AND NOT v_has_forbidden;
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
    AND status IN ('new', 'queued', 'starting', 'in-progress')
    AND coalesce(started_at, created_at)
    > now() - make_interval(mins => max_duration_minutes);

SELECT ok(
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_build_no_exclude('
        || '''99142000-0000-4000-8000-000000000001'')',
        '%idx_build_requests_owner_org_active_slot%',
        'Seq Scan',
        'force_custom_plan',
        FALSE
    ),
    'build slot count uses partial index without Seq Scan (custom plan)'
);

SELECT ok(
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_build_no_exclude('
        || '''99142000-0000-4000-8000-000000000001'')',
        '%idx_build_requests_owner_org_active_slot%',
        'Seq Scan',
        'force_generic_plan',
        FALSE
    ),
    'build slot count uses partial index without Seq Scan (generic plan)'
);

SELECT ok(
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_build_with_exclude('
        || '''99142000-0000-4000-8000-000000000001'', '
        || '''99142000-0000-4000-8000-000000000101'')',
        '%idx_build_requests_owner_org_active_slot%',
        'Seq Scan',
        'force_generic_plan',
        FALSE
    ),
    'build slot count with exclusion uses partial index (generic plan)'
);

-- Skipped-migration case: when idx_simulator_sessions_owner_org_active_slot is
-- absent before the concurrent ops script runs, the positive status IN (...)
-- predicate still hits the existing simulator_sessions_owner_active_idx.
SAVEPOINT sp_skipped_sim_index;
DROP INDEX public.idx_simulator_sessions_owner_org_active_slot;

SELECT
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_simulator('
        || '''99142000-0000-4000-8000-000000000001'')',
        '%simulator_sessions_owner_active_idx%',
        'Seq Scan',
        'force_custom_plan',
        FALSE
    ) AS skipped_sim_custom
\gset

SELECT
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_simulator('
        || '''99142000-0000-4000-8000-000000000001'')',
        '%Index Scan using simulator_sessions_owner_active_idx%',
        'Seq Scan',
        'force_generic_plan',
        FALSE
    ) AS skipped_sim_generic
\gset

-- Re-running the actual migration builds the missing index and restores
-- caller lock_timeout.
SET LOCAL lock_timeout = '1234ms';
\ir ../migrations/20261230154000_active_build_and_simulator_slot_indexes.sql

SELECT
    (
        EXISTS (
            SELECT 1
            FROM pg_catalog.pg_index AS i
            INNER JOIN pg_catalog.pg_class AS idx ON i.indexrelid = idx.oid
            INNER JOIN pg_catalog.pg_namespace AS ns
                ON idx.relnamespace = ns.oid
            WHERE
                ns.nspname = 'public'
                AND idx.relname = 'idx_simulator_sessions_owner_org_active_slot'
                AND i.indisvalid
        )
    ) AS rebuilt_valid,
    pg_catalog.current_setting('lock_timeout') AS rebuilt_lock_timeout
\gset

ROLLBACK TO SAVEPOINT sp_skipped_sim_index;
RELEASE SAVEPOINT sp_skipped_sim_index;

SELECT ok(
    :'skipped_sim_custom'::boolean,
    'skipped sim index uses simulator_sessions_owner_active_idx (custom)'
);

SELECT ok(
    :'skipped_sim_generic'::boolean,
    'skipped sim index uses simulator_sessions_owner_active_idx (generic)'
);

SELECT ok(
    :'rebuilt_valid'::boolean,
    'actual migration recreates missing simulator index as valid on small table'
);

SELECT is(
    :'rebuilt_lock_timeout'::text,
    '1234ms'::text,
    'actual migration restores caller lock_timeout after building an index'
);

-- Covering-index case: verify idx_simulator_sessions_owner_org_active_slot
-- itself serves the query with an Index Only Scan in custom and generic plans
-- with enable_seqscan = on (disabling bitmapscan only for the custom plan
-- because newly inserted uncommitted rows have relallvisible = 0).
SAVEPOINT sp_covering_sim_index;
DROP INDEX public.simulator_sessions_owner_active_idx;

SELECT
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_simulator('
        || '''99142000-0000-4000-8000-000000000001'')',
        '%Index Only Scan using idx_simulator_sessions_owner_org_active_slot%',
        'Seq Scan',
        'force_custom_plan',
        TRUE
    ) AS covering_sim_custom
\gset

SELECT
    pg_temp.plan_matches(
        'EXPLAIN EXECUTE slot_simulator('
        || '''99142000-0000-4000-8000-000000000001'')',
        '%Index Only Scan using idx_simulator_sessions_owner_org_active_slot%',
        'Seq Scan',
        'force_generic_plan',
        FALSE
    ) AS covering_sim_generic
\gset

ROLLBACK TO SAVEPOINT sp_covering_sim_index;
RELEASE SAVEPOINT sp_covering_sim_index;

SELECT ok(
    :'covering_sim_custom'::boolean,
    'simulator slot count uses covering Index Only Scan (custom plan)'
);

SELECT ok(
    :'covering_sim_generic'::boolean,
    'simulator slot count uses covering Index Only Scan (generic plan)'
);

-- Invalid-index case: an existing INVALID index with the target name must be
-- skipped inline without DROP INDEX (avoiding AccessExclusiveLock).
SAVEPOINT sp_invalid_index;
DROP INDEX public.idx_simulator_sessions_owner_org_active_slot;

CREATE TABLE public._test_invalid_slot_idx_parent (
    id integer NOT NULL
) PARTITION BY RANGE (id);

CREATE TABLE public._test_invalid_slot_idx_child
PARTITION OF public._test_invalid_slot_idx_parent
FOR VALUES FROM (1) TO (10);

CREATE INDEX idx_simulator_sessions_owner_org_active_slot
ON ONLY public._test_invalid_slot_idx_parent (id);

CREATE TEMP TABLE _test_invalid_idx_snapshot AS
SELECT
    idx.oid AS idx_oid,
    i.indisvalid
FROM pg_catalog.pg_class AS idx
INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
INNER JOIN pg_catalog.pg_index AS i ON idx.oid = i.indexrelid
WHERE
    ns.nspname = 'public'
    AND idx.relname = 'idx_simulator_sessions_owner_org_active_slot';

SET LOCAL lock_timeout = '1234ms';
\ir ../migrations/20261230154000_active_build_and_simulator_slot_indexes.sql

SELECT
    (
        EXISTS (
            SELECT 1
            FROM pg_catalog.pg_class AS idx
            INNER JOIN pg_catalog.pg_namespace AS ns
                ON idx.relnamespace = ns.oid
            INNER JOIN pg_catalog.pg_index AS i ON idx.oid = i.indexrelid
            INNER JOIN _test_invalid_idx_snapshot AS snap
                ON idx.oid = snap.idx_oid
            WHERE
                ns.nspname = 'public'
                AND idx.relname = 'idx_simulator_sessions_owner_org_active_slot'
                AND NOT snap.indisvalid
                AND NOT i.indisvalid
        )
    ) AS invalid_skipped_inline,
    pg_catalog.current_setting('lock_timeout') AS invalid_lock_timeout
\gset

ROLLBACK TO SAVEPOINT sp_invalid_index;
RELEASE SAVEPOINT sp_invalid_index;

SELECT ok(
    :'invalid_skipped_inline'::boolean,
    'actual migration skips existing INVALID index inline without DROP INDEX'
);

SELECT is(
    :'invalid_lock_timeout'::text,
    '1234ms'::text,
    'actual migration restores lock_timeout when skipping an INVALID index'
);

SELECT * FROM finish(); -- noqa: AM04

ROLLBACK;
