BEGIN;

SELECT plan(25);

-- =============================================================================
-- 1. Function security attributes, ownership, and grants preserved
-- =============================================================================

SELECT
    ok(
        (
            SELECT
                prosecdef
                AND proconfig = ARRAY['search_path=""']
                AND pg_catalog.pg_get_userbyid(proowner)::text = 'postgres'
            FROM pg_catalog.pg_proc
            WHERE oid = 'public.plugin_state_sync_tick()'::regprocedure
        ),
        'plugin_state_sync_tick keeps SECURITY DEFINER and empty search_path'
    );

SELECT
    ok(
        NOT pg_catalog.has_function_privilege(
            'anon', 'public.plugin_state_sync_tick()', 'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'authenticated', 'public.plugin_state_sync_tick()', 'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
            'service_role', 'public.plugin_state_sync_tick()', 'EXECUTE'
        ),
        'plugin_state_sync_tick stays service_role only'
    );

SELECT
    ok(
        (
            SELECT
                prosecdef
                AND proconfig = ARRAY['search_path=""']
                AND pg_catalog.pg_get_userbyid(proowner)::text = 'postgres'
            FROM pg_catalog.pg_proc
            WHERE oid = (
                'public.apply_usage_overage('
                'uuid, public.credit_metric_type, numeric, '
                'timestamptz, timestamptz, jsonb, numeric)'
            )::regprocedure
        ),
        'apply_usage_overage keeps SECURITY DEFINER and empty search_path'
    );

SELECT
    ok(
        NOT pg_catalog.has_function_privilege(
            'anon',
            'public.apply_usage_overage('
            'uuid, public.credit_metric_type, numeric, '
            'timestamptz, timestamptz, jsonb, numeric)',
            'EXECUTE'
        )
        AND NOT pg_catalog.has_function_privilege(
            'authenticated',
            'public.apply_usage_overage('
            'uuid, public.credit_metric_type, numeric, '
            'timestamptz, timestamptz, jsonb, numeric)',
            'EXECUTE'
        )
        AND pg_catalog.has_function_privilege(
            'service_role',
            'public.apply_usage_overage('
            'uuid, public.credit_metric_type, numeric, '
            'timestamptz, timestamptz, jsonb, numeric)',
            'EXECUTE'
        ),
        'apply_usage_overage stays service_role only'
    );

-- =============================================================================
-- 2. Expected indexes exist, are valid, and preserve deleted_apps uniqueness
-- =============================================================================

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM pg_catalog.pg_index AS i
            INNER JOIN pg_catalog.pg_class AS c ON i.indexrelid = c.oid
            INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
            WHERE
                n.nspname = 'public'
                AND c.relname = (
                    'idx_usage_overage_events_org_metric_cycle_created'
                )
                AND i.indisvalid
        ),
        'idx_usage_overage_events_org_metric_cycle_created exists and is valid'
    );

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM pg_catalog.pg_index AS i
            INNER JOIN pg_catalog.pg_class AS c ON i.indexrelid = c.oid
            INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
            WHERE
                n.nspname = 'public'
                AND c.relname = 'idx_deleted_apps_owner_org_app_id'
                AND i.indisvalid
        ),
        'idx_deleted_apps_owner_org_app_id exists and is valid'
    );

SELECT
    ok(
        EXISTS (
            SELECT 1
            FROM pg_catalog.pg_constraint AS con
            INNER JOIN pg_catalog.pg_class AS rel ON con.conrelid = rel.oid
            INNER JOIN pg_catalog.pg_namespace AS n ON rel.relnamespace = n.oid
            WHERE
                n.nspname = 'public'
                AND rel.relname = 'deleted_apps'
                AND con.conname = 'deleted_apps_app_id_owner_org_key'
                AND con.contype = 'u'
        ),
        'deleted_apps_app_id_owner_org_key unique constraint remains intact'
    );

-- =============================================================================
-- 3. Plugin sync stale-app selection: parity across NULL, expired, fresh,
--    pending/failed exclusions, and timestamp tie-breaks
-- =============================================================================

SELECT pg_catalog.set_config('capgo.plugin_state_wake_sent', 'on', true);
INSERT INTO private.settings (name, value)
VALUES ('CAPGO_PLUGIN_STATE_SYNC_ENABLED', 'true')
ON CONFLICT (name) DO UPDATE SET value = excluded.value;

-- Isolate plugin_state_sync tables within this rolled-back transaction.
DELETE FROM public.plugin_state_sync_pending;
DELETE FROM public.plugin_state_sync_failed;
DELETE FROM public.plugin_state_sync_apps;

-- Insert:
-- - 10 NULL rows (2 excluded via pending/failed => 8 eligible NULLs)
-- - 10 expired rows at T1 = now() - 5 days (2 excluded => 8 eligible)
-- - 15 expired rows at T2 = now() - 3 days (9 picked to hit batch = 25)
-- - 10 expired rows at T3 = now() - 2 days (eligible, past top 25)
-- - 30 fresh rows at now() - 1 hour (must never be picked)
INSERT INTO public.plugin_state_sync_apps (app_id, synced_at, app_synced_at)
SELECT
    'com.pgtap.sync.null.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '10 days' AS synced_at,
    null::timestamptz AS app_synced_at
FROM pg_catalog.generate_series(1, 10) AS n
UNION ALL
SELECT
    'com.pgtap.sync.t1.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '5 days' AS synced_at,
    pg_catalog.now() - interval '5 days' AS app_synced_at
FROM pg_catalog.generate_series(1, 10) AS n
UNION ALL
SELECT
    'com.pgtap.sync.t2.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '3 days' AS synced_at,
    pg_catalog.now() - interval '3 days' AS app_synced_at
FROM pg_catalog.generate_series(1, 15) AS n
UNION ALL
SELECT
    'com.pgtap.sync.t3.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '2 days' AS synced_at,
    pg_catalog.now() - interval '2 days' AS app_synced_at
FROM pg_catalog.generate_series(1, 10) AS n
UNION ALL
SELECT
    'com.pgtap.sync.fresh.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '1 hour' AS synced_at,
    pg_catalog.now() - interval '1 hour' AS app_synced_at
FROM pg_catalog.generate_series(1, 30) AS n;

-- Exclude 2 NULL rows and 2 T1 rows via pending / failed tables.
INSERT INTO public.plugin_state_sync_pending (app_id, kind, ref)
VALUES
    ('com.pgtap.sync.null.01', 'app', ''),
    ('com.pgtap.sync.t1.01', 'app', '');

INSERT INTO public.plugin_state_sync_failed (app_id, kind, ref, repair_at)
VALUES
    ('com.pgtap.sync.null.02', 'app', '', pg_catalog.now() + interval '1 day'),
    ('com.pgtap.sync.t1.02', 'app', '', pg_catalog.now() + interval '1 day');

-- Avoid unrelated policy wake noise during tick.
UPDATE public.serving_policy_sync_progress
SET done_at = pg_catalog.now();

SELECT public.plugin_state_sync_tick();

-- Newly enqueued rows exclude the 2 pre-existing pending rows.
SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE
                app_id NOT IN ('com.pgtap.sync.null.01', 'com.pgtap.sync.t1.01')
        ),
        25,
        'plugin_state_sync_tick enqueues exactly v_batch (25) stale apps'
    );

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE
                app_id LIKE 'com.pgtap.sync.null.%'
                AND app_id <> 'com.pgtap.sync.null.01'
        ),
        8,
        'plugin_state_sync_tick picks all 8 eligible NULL apps first'
    );

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE
                app_id LIKE 'com.pgtap.sync.t1.%'
                AND app_id <> 'com.pgtap.sync.t1.01'
        ),
        8,
        'plugin_state_sync_tick picks all 8 eligible oldest expired apps next'
    );

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE app_id LIKE 'com.pgtap.sync.t2.%'
        ),
        9,
        'plugin_state_sync_tick fills remaining 9 slots from T2 tie group'
    );

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE
                app_id LIKE 'com.pgtap.sync.t3.%'
                OR app_id LIKE 'com.pgtap.sync.fresh.%'
                OR app_id IN ('com.pgtap.sync.null.02', 'com.pgtap.sync.t1.02')
        ),
        0,
        'plugin_state_sync_tick excludes T3, fresh, and failed apps'
    );

-- Second pass: remaining 6 T2 rows + all 10 T3 rows = 16 apps.
SELECT public.plugin_state_sync_tick();

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE app_id LIKE 'com.pgtap.sync.t2.%'
        ),
        15,
        'second tick finishes all remaining T2 tied apps'
    );

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE app_id LIKE 'com.pgtap.sync.t3.%'
        ),
        10,
        'second tick picks all 10 T3 expired apps'
    );

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE
                app_id LIKE 'com.pgtap.sync.fresh.%'
                OR app_id IN ('com.pgtap.sync.null.02', 'com.pgtap.sync.t1.02')
        ),
        0,
        'second tick never picks fresh or failed apps'
    );

-- Verify NULL-only overflow (>25 NULL rows) still caps at 25 NULLs.
DELETE FROM public.plugin_state_sync_pending;
DELETE FROM public.plugin_state_sync_failed;
DELETE FROM public.plugin_state_sync_apps;

INSERT INTO public.plugin_state_sync_apps (app_id, synced_at, app_synced_at)
SELECT
    'com.pgtap.sync.manynull.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '10 days' AS synced_at,
    null::timestamptz AS app_synced_at
FROM pg_catalog.generate_series(1, 30) AS n
UNION ALL
SELECT
    'com.pgtap.sync.old.' || lpad(n::text, 2, '0') AS app_id,
    pg_catalog.now() - interval '5 days' AS synced_at,
    pg_catalog.now() - interval '5 days' AS app_synced_at
FROM pg_catalog.generate_series(1, 10) AS n;

SELECT public.plugin_state_sync_tick();

SELECT
    is(
        (
            SELECT pg_catalog.count(*)::int
            FROM public.plugin_state_sync_pending
            WHERE app_id LIKE 'com.pgtap.sync.manynull.%'
        ),
        25,
        'when >25 NULL apps exist, outer LIMIT 25 picks 25 NULL apps first'
    );

-- =============================================================================
-- 4. apply_usage_overage: parity across all NULL / non-NULL date combinations
--    and index usage on idx_usage_overage_events_org_metric_cycle_created
-- =============================================================================

CREATE TEMP TABLE test_overage_fx ON COMMIT DROP AS
SELECT
    gen_random_uuid() AS org_id,
    '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid AS user_id,
    '2026-05-01 00:00:00+00'::timestamptz AS cycle_start,
    '2026-06-01 00:00:00+00'::timestamptz AS cycle_end;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT
    org_id,
    user_id,
    'pgtap-141-overage-org' AS org_name,
    'pgtap-141-overage@example.com' AS management_email
FROM test_overage_fx;

-- Seed 600 historical overage events across other cycles/metrics.
INSERT INTO
    public.usage_overage_events (
        org_id,
        metric,
        overage_amount,
        credits_estimated,
        credits_debited,
        billing_cycle_start,
        billing_cycle_end,
        created_at
    )
SELECT
    f.org_id,
    CASE
        WHEN n % 2 = 0 THEN 'mau'::public.credit_metric_type
        ELSE 'storage'::public.credit_metric_type
    END AS metric,
    1000 AS overage_amount,
    3 AS credits_estimated,
    1 AS credits_debited,
    date '2025-01-01' + ((n % 12) * 30) AS billing_cycle_start,
    date '2025-01-31' + ((n % 12) * 30) AS billing_cycle_end,
    pg_catalog.now() - (n || ' minutes')::interval AS created_at
FROM test_overage_fx AS f
CROSS JOIN pg_catalog.generate_series(1, 600) AS n;

-- (a) Non-null start & end: first call inserts event, second unchanged call
--     reuses same event_id, and existing credits_debited sum is respected.
CREATE TEMP TABLE overage_nn_1 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        f.cycle_start,
        f.cycle_end,
        '{"case":"nn1"}'::jsonb,
        2000
    ) AS r;

CREATE TEMP TABLE overage_nn_2 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        f.cycle_start,
        f.cycle_end,
        '{"case":"nn2"}'::jsonb,
        2000
    ) AS r;

SELECT
    is(
        (SELECT overage_event_id FROM overage_nn_2),
        (SELECT overage_event_id FROM overage_nn_1),
        'apply_usage_overage (non-null, non-null) reuses latest event'
    );

-- Seed a manual debit on that cycle to confirm SUM(credits_debited) matches.
UPDATE public.usage_overage_events
SET credits_debited = 1.5
WHERE id = (SELECT overage_event_id FROM overage_nn_1);

SELECT
    is(
        (
            SELECT r.credits_remaining
            FROM test_overage_fx AS f,
                LATERAL public.apply_usage_overage(
                    f.org_id,
                    'mau'::public.credit_metric_type,
                    1000,
                    f.cycle_start,
                    f.cycle_end,
                    '{"case":"nn3"}'::jsonb,
                    2000
                ) AS r
        ),
        1.5::numeric,
        'apply_usage_overage (non-null, non-null) sums cycle credits_debited'
    );

-- (b) (NULL, non-null) cycle bounds: isolates from non-null and reuses event.
CREATE TEMP TABLE overage_null_start_1 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        null::timestamptz,
        f.cycle_end,
        '{"case":"null_start_1"}'::jsonb,
        2000
    ) AS r;

CREATE TEMP TABLE overage_null_start_2 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        null::timestamptz,
        f.cycle_end,
        '{"case":"null_start_2"}'::jsonb,
        2000
    ) AS r;

SELECT
    ok(
        (SELECT overage_event_id FROM overage_null_start_1)
        IS DISTINCT FROM (SELECT overage_event_id FROM overage_nn_1)
        AND (SELECT overage_event_id FROM overage_null_start_2)
        = (SELECT overage_event_id FROM overage_null_start_1),
        'apply_usage_overage (NULL, non-null) isolates and reuses its event'
    );

-- (c) (non-null, NULL) cycle bounds: isolates from other cycles and reuses.
CREATE TEMP TABLE overage_null_end_1 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        f.cycle_start,
        null::timestamptz,
        '{"case":"null_end_1"}'::jsonb,
        2000
    ) AS r;

CREATE TEMP TABLE overage_null_end_2 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        f.cycle_start,
        null::timestamptz,
        '{"case":"null_end_2"}'::jsonb,
        2000
    ) AS r;

SELECT
    ok(
        (SELECT overage_event_id FROM overage_null_end_1)
        IS DISTINCT FROM (SELECT overage_event_id FROM overage_nn_1)
        AND (SELECT overage_event_id FROM overage_null_end_1)
        IS DISTINCT FROM (SELECT overage_event_id FROM overage_null_start_1)
        AND (SELECT overage_event_id FROM overage_null_end_2)
        = (SELECT overage_event_id FROM overage_null_end_1),
        'apply_usage_overage (non-null, NULL) isolates and reuses its event'
    );

-- (d) (NULL, NULL) cycle bounds: isolates from all other cycles and reuses.
CREATE TEMP TABLE overage_both_null_1 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        null::timestamptz,
        null::timestamptz,
        '{"case":"both_null_1"}'::jsonb,
        2000
    ) AS r;

CREATE TEMP TABLE overage_both_null_2 ON COMMIT DROP AS
SELECT r.overage_event_id
FROM test_overage_fx AS f,
    LATERAL public.apply_usage_overage(
        f.org_id,
        'mau'::public.credit_metric_type,
        1000,
        null::timestamptz,
        null::timestamptz,
        '{"case":"both_null_2"}'::jsonb,
        2000
    ) AS r;

SELECT
    ok(
        (SELECT overage_event_id FROM overage_both_null_1)
        IS DISTINCT FROM (SELECT overage_event_id FROM overage_nn_1)
        AND (SELECT overage_event_id FROM overage_both_null_1)
        IS DISTINCT FROM (SELECT overage_event_id FROM overage_null_start_1)
        AND (SELECT overage_event_id FROM overage_both_null_1)
        IS DISTINCT FROM (SELECT overage_event_id FROM overage_null_end_1)
        AND (SELECT overage_event_id FROM overage_both_null_2)
        = (SELECT overage_event_id FROM overage_both_null_1),
        'apply_usage_overage (NULL, NULL) isolates and reuses its event'
    );

-- Verify index plan usage on idx_usage_overage_events_org_metric_cycle_created.
ANALYZE public.usage_overage_events;

CREATE FUNCTION pg_temp.explain_json(p_sql text)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_plan json;
BEGIN
  EXECUTE 'EXPLAIN (FORMAT JSON) ' || p_sql INTO v_plan;
  RETURN v_plan::text;
END;
$$;

SELECT
    ok(
        pg_temp.explain_json(
            pg_catalog.format(
                $q$
                SELECT uoe.id, uoe.overage_amount
                FROM public.usage_overage_events AS uoe
                WHERE uoe.org_id = %L::uuid
                  AND uoe.metric = 'mau'::public.credit_metric_type
                  AND uoe.billing_cycle_start = DATE '2026-05-01'
                  AND uoe.billing_cycle_end = DATE '2026-06-01'
                ORDER BY uoe.created_at DESC
                LIMIT 1
                $q$,
                (SELECT org_id FROM test_overage_fx)
            )
        ) LIKE '%idx_usage_overage_events_org_metric_cycle_created%',
        'latest overage cycle lookup uses composite cycle index'
    );

SELECT
    ok(
        pg_temp.explain_json(
            pg_catalog.format(
                $q$
                SELECT COALESCE(pg_catalog.sum(uoe.credits_debited), 0)
                FROM public.usage_overage_events AS uoe
                WHERE uoe.org_id = %L::uuid
                  AND uoe.metric = 'mau'::public.credit_metric_type
                  AND uoe.billing_cycle_start = DATE '2026-05-01'
                  AND uoe.billing_cycle_end = DATE '2026-06-01'
                $q$,
                (SELECT org_id FROM test_overage_fx)
            )
        ) LIKE '%idx_usage_overage_events_org_metric_cycle_created%',
        'cycle credits_debited sum uses composite cycle index'
    );

-- =============================================================================
-- 5. deleted_apps owner_org lookup uses idx_deleted_apps_owner_org_app_id
-- =============================================================================

-- Seed rows across distinct orgs so planner chooses index scan over seq scan.
INSERT INTO public.deleted_apps (app_id, owner_org)
SELECT
    'com.pgtap.deleted.noise.' || n::text AS app_id,
    md5('pgtap-141-noise-org-' || (n % 50)::text)::uuid AS owner_org
FROM pg_catalog.generate_series(1, 1000) AS n;

INSERT INTO public.deleted_apps (app_id, owner_org)
SELECT
    'com.pgtap.deleted.target.' || n::text AS app_id,
    f.org_id
FROM test_overage_fx AS f
CROSS JOIN pg_catalog.generate_series(1, 3) AS n;

ANALYZE public.deleted_apps;

SELECT
    ok(
        pg_temp.explain_json(
            pg_catalog.format(
                $q$
                SELECT deleted_apps.app_id
                FROM public.deleted_apps
                WHERE deleted_apps.owner_org = %L::uuid
                $q$,
                (SELECT org_id FROM test_overage_fx)
            )
        ) LIKE '%idx_deleted_apps_owner_org_app_id%',
        'deleted_apps owner_org lookup uses idx_deleted_apps_owner_org_app_id'
    );

-- Verify plugin_state_sync_apps UNION ALL query uses app_synced_at index.
INSERT INTO public.plugin_state_sync_apps (app_id, synced_at, app_synced_at)
SELECT
    'com.pgtap.sync.plan.' || n::text AS app_id,
    pg_catalog.now() - interval '1 hour' AS synced_at,
    pg_catalog.now() - interval '1 hour' AS app_synced_at
FROM pg_catalog.generate_series(1, 2000) AS n;

ANALYZE public.plugin_state_sync_apps;

SELECT
    ok(
        pg_temp.explain_json(
            $q$
            SELECT candidates.app_id
            FROM (
              (
                SELECT s.app_id, s.app_synced_at
                FROM public.plugin_state_sync_apps AS s
                WHERE s.app_synced_at IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM public.plugin_state_sync_pending AS p
                    WHERE p.app_id = s.app_id
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.plugin_state_sync_failed AS f
                    WHERE f.app_id = s.app_id
                  )
                ORDER BY s.app_synced_at NULLS FIRST
                LIMIT 25
              )
              UNION ALL
              (
                SELECT s.app_id, s.app_synced_at
                FROM public.plugin_state_sync_apps AS s
                WHERE s.app_synced_at < pg_catalog.now() - interval '1 day'
                  AND NOT EXISTS (
                    SELECT 1 FROM public.plugin_state_sync_pending AS p
                    WHERE p.app_id = s.app_id
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.plugin_state_sync_failed AS f
                    WHERE f.app_id = s.app_id
                  )
                ORDER BY s.app_synced_at NULLS FIRST
                LIMIT 25
              )
            ) AS candidates
            ORDER BY candidates.app_synced_at NULLS FIRST
            LIMIT 25
            $q$
        ) LIKE '%plugin_state_sync_apps_app_synced_at_idx%',
        'plugin_state_sync_tick UNION ALL uses app_synced_at index'
    );

SELECT * FROM finish(); -- noqa: AM04

ROLLBACK;
