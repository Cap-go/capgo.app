-- Verify dead public.app_onboarding_refresh_schedule_idx is dropped (restoring
-- HOT updates on queued_refresh_at / refreshed_at) and case-insensitive email
-- expression indexes exist and are selected by the planner on public.users and
-- public.orgs.
BEGIN;

SELECT plan(11);

-- Helper: extract EXPLAIN (FORMAT JSON) text with seqscan disabled.
CREATE FUNCTION pg_temp.explain_index_plan(p_sql text)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_prev_seqscan text := pg_catalog.current_setting('enable_seqscan');
    v_plan json;
BEGIN
    PERFORM pg_catalog.set_config('enable_seqscan', 'off', true);
    BEGIN
        EXECUTE 'EXPLAIN (FORMAT JSON) ' || p_sql INTO v_plan;
    EXCEPTION
        WHEN OTHERS THEN
            PERFORM pg_catalog.set_config('enable_seqscan', v_prev_seqscan, true);
            RAISE;
    END;
    PERFORM pg_catalog.set_config('enable_seqscan', v_prev_seqscan, true);
    RETURN v_plan::text;
END;
$$;

-- 1. app_onboarding_refresh_schedule_idx is gone, leaving only the PK index.
SELECT ok(
    NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class AS c
        INNER JOIN pg_catalog.pg_namespace AS n ON c.relnamespace = n.oid
        WHERE
            n.nspname = 'public'
            AND c.relname = 'app_onboarding_refresh_schedule_idx'
    ),
    'app_onboarding_refresh_schedule_idx is dropped'
);

SELECT is(
    (
        SELECT pg_catalog.array_agg(idx.relname::text ORDER BY idx.relname)
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS tbl ON i.indrelid = tbl.oid
        INNER JOIN pg_catalog.pg_namespace AS ns ON tbl.relnamespace = ns.oid
        INNER JOIN pg_catalog.pg_class AS idx ON i.indexrelid = idx.oid
        WHERE
            ns.nspname = 'public'
            AND tbl.relname = 'app_onboarding'
    ),
    ARRAY['app_onboarding_pkey']::text[],
    'app_onboarding keeps only app_onboarding_pkey so updates stay HOT'
);

-- 2. Repeated updates to queued_refresh_at / refreshed_at produce HOT updates.
CREATE TEMP TABLE fx_onboarding ON COMMIT DROP AS
SELECT
    gen_random_uuid() AS user_id,
    gen_random_uuid() AS org_id,
    'com.pgtap.137.hot'::varchar AS app_id,
    pg_catalog.pg_stat_get_xact_tuples_hot_updated(
        'public.app_onboarding'::regclass
    ) AS hot_before;

SET LOCAL session_replication_role = replica;

INSERT INTO public.users (id, email)
SELECT
    user_id,
    'MixedCase.User.137@Example.COM' AS email
FROM fx_onboarding;

INSERT INTO public.orgs (id, created_by, name, management_email)
SELECT
    org_id,
    user_id,
    'pgtap-137-org' AS org_name,
    'MixedCase.Org.137@Example.COM' AS management_email
FROM fx_onboarding;

INSERT INTO public.apps (app_id, owner_org, user_id, name, icon_url)
SELECT
    app_id,
    org_id,
    user_id,
    'HOT Test App' AS app_name,
    '' AS icon_url
FROM fx_onboarding;

-- Isolate the fixture on an empty heap page within the rolled-back test
-- transaction so page occupancy cannot prevent deterministic HOT updates.
TRUNCATE TABLE public.app_onboarding;

INSERT INTO public.app_onboarding (app_id, queued_refresh_at, refreshed_at)
SELECT
    app_id,
    now() - interval '1 hour' AS queued_refresh_at,
    now() - interval '2 hours' AS refreshed_at
FROM fx_onboarding;

SET LOCAL session_replication_role = origin;

UPDATE public.app_onboarding
SET queued_refresh_at = now() - interval '30 minutes'
WHERE app_id = (SELECT app_id FROM fx_onboarding);

UPDATE public.app_onboarding
SET refreshed_at = now() - interval '20 minutes'
WHERE app_id = (SELECT app_id FROM fx_onboarding);

UPDATE public.app_onboarding
SET
    queued_refresh_at = now() - interval '10 minutes',
    refreshed_at = now() - interval '5 minutes'
WHERE app_id = (SELECT app_id FROM fx_onboarding);

SELECT cmp_ok(
    pg_catalog.pg_stat_get_xact_tuples_hot_updated(
        'public.app_onboarding'::regclass
    ) - (SELECT hot_before FROM fx_onboarding),
    '>=',
    3::bigint,
    'app_onboarding refresh updates produce HOT updates'
);

-- 3. idx_users_lower_email exists, is valid, and has the expected expression.
SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS idx ON i.indexrelid = idx.oid
        INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
        WHERE
            ns.nspname = 'public'
            AND idx.relname = 'idx_users_lower_email'
            AND i.indisvalid
    ),
    'idx_users_lower_email exists and is valid'
);

SELECT is(
    pg_catalog.pg_get_indexdef(
        pg_catalog.to_regclass('public.idx_users_lower_email'),
        1,
        true
    ),
    'lower(email::text)',
    'idx_users_lower_email indexes lower(email::text)'
);

-- 4. idx_orgs_lower_management_email exists, is valid, and matches expression.
SELECT ok(
    EXISTS (
        SELECT 1
        FROM pg_catalog.pg_index AS i
        INNER JOIN pg_catalog.pg_class AS idx ON i.indexrelid = idx.oid
        INNER JOIN pg_catalog.pg_namespace AS ns ON idx.relnamespace = ns.oid
        WHERE
            ns.nspname = 'public'
            AND idx.relname = 'idx_orgs_lower_management_email'
            AND i.indisvalid
    ),
    'idx_orgs_lower_management_email exists and is valid'
);

SELECT is(
    pg_catalog.pg_get_indexdef(
        pg_catalog.to_regclass('public.idx_orgs_lower_management_email'),
        1,
        true
    ),
    'lower(management_email)',
    'idx_orgs_lower_management_email indexes lower(management_email)'
);

-- 5. Planner chooses the expression indexes for case-insensitive lookups
--    and returns the expected mixed-case rows.
SELECT matches(
    pg_temp.explain_index_plan(
        $$
        SELECT id
        FROM public.users
        WHERE lower(email) = lower('mixedcase.user.137@example.com')
        $$
    ),
    'idx_users_lower_email',
    'EXPLAIN uses idx_users_lower_email for lower(email) lookup'
);

SELECT is(
    (
        SELECT id
        FROM public.users
        WHERE
            pg_catalog.lower(email::text)
            = pg_catalog.lower('mixedcase.user.137@example.com')
    ),
    (SELECT user_id FROM fx_onboarding),
    'case-insensitive lookup on public.users returns the expected row'
);

SELECT matches(
    pg_temp.explain_index_plan(
        $$
        SELECT id
        FROM public.orgs
        WHERE lower(management_email) = lower('mixedcase.org.137@example.com')
        $$
    ),
    'idx_orgs_lower_management_email',
    'EXPLAIN uses idx_orgs_lower_management_email for lower(management_email)'
);

SELECT is(
    (
        SELECT id
        FROM public.orgs
        WHERE
            pg_catalog.lower(management_email)
            = pg_catalog.lower('mixedcase.org.137@example.com')
    ),
    (SELECT org_id FROM fx_onboarding),
    'case-insensitive lookup on public.orgs returns the expected row'
);

SELECT finish();

ROLLBACK;
