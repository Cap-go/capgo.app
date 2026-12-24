-- 08_plan_functions.sql
BEGIN;


SELECT plan(17);

-- Test get_current_plan_max_org
SELECT
    results_eq(
        'SELECT (get_current_plan_max_org(''22dbad8a-b885-4309-9b3b-a09f8460fb6d'')).mau',
        $$VALUES (2000::bigint)$$,
        'get_current_plan_max_org test - correct mau'
    );

SELECT
    results_eq(
        'SELECT (get_current_plan_max_org(''22dbad8a-b885-4309-9b3b-a09f8460fb6d'')).bandwidth',
        $$VALUES (13958643712::bigint)$$,
        'get_current_plan_max_org test - correct bandwidth'
    );

SELECT
    results_eq(
        'SELECT (get_current_plan_max_org(''22dbad8a-b885-4309-9b3b-a09f8460fb6d'')).storage',
        $$VALUES (1073741824::bigint)$$,
        'get_current_plan_max_org test - correct storage'
    );

SELECT
    results_eq(
        'SELECT (get_current_plan_max_org(''22dbad8a-b885-4309-9b3b-a09f8460fb6d'')).build_time_unit',
        $$VALUES (3600::bigint)$$,
        'get_current_plan_max_org test - correct build_time_unit'
    );

-- Test get_current_plan_max_org negative cases
SELECT
    ok(
        (
            get_current_plan_max_org('00000000-0000-0000-0000-000000000000')
        ).mau IS NOT NULL,
        'get_current_plan_max_org test - non-existent org returns valid plan'
    );

SELECT tests.clear_authentication();

SELECT
    is(
        has_function_privilege(
            'anon'::name,
            'public.get_current_plan_max_org(uuid)'::regprocedure,
            'EXECUTE'
        ),
        false,
        'get_current_plan_max_org test - anonymous execute is blocked'
    );

-- Test get_current_plan_name_org
SELECT tests.authenticate_as('test_admin');
SELECT
    is(
        get_current_plan_name_org('22dbad8a-b885-4309-9b3b-a09f8460fb6d'),
        'Solo',
        'get_current_plan_name_org test - correct plan name'
    );

SELECT
    is(
        get_current_plan_name_org('11111111-1111-1111-1111-111111111111'),
        NULL,
        'get_current_plan_name_org test - org does not exist'
    );
-- Test get_current_plan_name_org negative cases
SELECT
    ok(
        get_current_plan_name_org(
            '00000000-0000-0000-0000-000000000000'
        ) IS NULL,
        'get_current_plan_name_org test - non-existent org returns null'
    );
SELECT tests.clear_authentication();

-- Test is_good_plan_v5_org
SELECT tests.authenticate_as('test_admin');

SELECT
    is(
        is_good_plan_v5_org('22dbad8a-b885-4309-9b3b-a09f8460fb6d'),
        TRUE,
        'is_good_plan_v5_org test - plan is good'
    );

-- Test is_good_plan_v5_org negative case
SELECT
    ok(
        is_good_plan_v5_org('00000000-0000-0000-0000-000000000000') IS NOT NULL,
        'is_good_plan_v5_org test - non-existent org returns valid result'
    );

SELECT tests.clear_authentication();

-- Test find_best_plan_v3
-- Retrieve Solo plan details and perform the test
SELECT
    is(
        find_best_plan_v3(
            (
                SELECT mau
                FROM
                    plans
                WHERE
                    id = '526e11d8-3c51-4581-ac92-4770c602f47c'
            ),
            (
                SELECT bandwidth
                FROM
                    plans
                WHERE
                    id = '526e11d8-3c51-4581-ac92-4770c602f47c'
            ),
            (
                SELECT storage
                FROM
                    plans
                WHERE
                    id = '526e11d8-3c51-4581-ac92-4770c602f47c'
            ),
            (
                SELECT build_time_unit
                FROM
                    plans
                WHERE
                    id = '526e11d8-3c51-4581-ac92-4770c602f47c'
            )
        ),
        'Solo',
        'find_best_plan_v3 test - fits Solo plan'
    );

-- Retrieve Team plan details and perform the test
SELECT
    is(
        find_best_plan_v3(
            (
                SELECT mau
                FROM
                    plans
                WHERE
                    id = 'abd76414-8f90-49a5-b3a4-8ff4d2e12c77'
            ),
            (
                SELECT bandwidth
                FROM
                    plans
                WHERE
                    id = 'abd76414-8f90-49a5-b3a4-8ff4d2e12c77'
            ),
            (
                SELECT storage
                FROM
                    plans
                WHERE
                    id = 'abd76414-8f90-49a5-b3a4-8ff4d2e12c77'
            ),
            (
                SELECT build_time_unit
                FROM
                    plans
                WHERE
                    id = 'abd76414-8f90-49a5-b3a4-8ff4d2e12c77'
            )
        ),
        'Team',
        'find_best_plan_v3 test - fits Team plan'
    );

-- Test find_best_plan_v3 negative cases
SELECT
    ok(
        find_best_plan_v3(0, 0, 0, 0) IS NOT NULL,
        'find_best_plan_v3 test - zero usage returns valid plan'
    );

SELECT
    ok(
        find_best_plan_v3(-100, -1, -1, -1) IS NOT NULL,
        'find_best_plan_v3 test - negative usage returns valid plan'
    );

-- Bandwidth is unlimited: it never moves the best or fitting plan
SELECT
    is(
        find_best_plan_v3(
            (SELECT mau FROM plans WHERE id = '526e11d8-3c51-4581-ac92-4770c602f47c'),
            (SELECT bandwidth FROM plans WHERE id = '745d7ab3-6cd6-4d65-b257-de6782d5ba50')::double precision * 100,
            (SELECT storage FROM plans WHERE id = '526e11d8-3c51-4581-ac92-4770c602f47c'),
            (SELECT build_time_unit FROM plans WHERE id = '526e11d8-3c51-4581-ac92-4770c602f47c')
        ),
        'Solo',
        'find_best_plan_v3 test - bandwidth 100x above Enterprise still fits Solo'
    );

SELECT
    is(
        (
            SELECT name
            FROM find_fit_plan_v3(
                (SELECT mau FROM plans WHERE id = '526e11d8-3c51-4581-ac92-4770c602f47c'),
                (SELECT bandwidth FROM plans WHERE id = '745d7ab3-6cd6-4d65-b257-de6782d5ba50') * 100,
                (SELECT storage FROM plans WHERE id = '526e11d8-3c51-4581-ac92-4770c602f47c'),
                (SELECT build_time_unit FROM plans WHERE id = '526e11d8-3c51-4581-ac92-4770c602f47c')
            )
            LIMIT 1
        ),
        'Solo'::character varying,
        'find_fit_plan_v3 test - bandwidth 100x above Enterprise still fits Solo'
    );

SELECT
    results_eq(
        'SELECT build_time_unit FROM plans WHERE id = ''745d7ab3-6cd6-4d65-b257-de6782d5ba50''',
        $$VALUES (120000::bigint)$$,
        'Enterprise plan has corrected build_time_unit of 120000 seconds (33 build hours)'
    );

SELECT *
FROM
    finish();

ROLLBACK;
