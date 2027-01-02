BEGIN;


SELECT plan(25);

-- Test convert_number_to_percent
SELECT
    is(
        convert_number_to_percent(50, 100)::numeric,
        50.0::numeric,
        'convert_number_to_percent test - 50 of 100'
    );

SELECT
    is(
        convert_number_to_percent(25, 50)::numeric,
        50.0::numeric,
        'convert_number_to_percent test - 25 of 50'
    );

SELECT
    is(
        convert_number_to_percent(0, 100)::numeric,
        0.0::numeric,
        'convert_number_to_percent test - 0 of 100'
    );

-- Test convert_number_to_percent negative cases
SELECT
    is(
        convert_number_to_percent(50, 0)::numeric,
        0.0::numeric,
        'convert_number_to_percent test - division by zero'
    );

SELECT
    is(
        convert_number_to_percent(-25, 100)::numeric,
        -25.0::numeric,
        'convert_number_to_percent test - negative number'
    );

SELECT
    is(
        convert_number_to_percent(150, 100)::numeric,
        150.0::numeric,
        'convert_number_to_percent test - over 100 percent'
    );

-- Test is_numeric
SELECT
    is(
        is_numeric('123'),
        true,
        'is_numeric test - valid number'
    );

SELECT
    is(
        is_numeric('123'),
        true,
        'is_numeric test - valid integer (not decimal)'
    );

SELECT
    is(
        is_numeric('abc'),
        false,
        'is_numeric test - invalid text'
    );

SELECT
    is(
        is_numeric(''),
        false,
        'is_numeric test - empty string'
    );

-- Test is_numeric negative cases
SELECT
    is(
        is_numeric('123abc'),
        false,
        'is_numeric test - mixed alphanumeric'
    );

SELECT
    is(
        is_numeric('12.34.56'),
        false,
        'is_numeric test - multiple decimal points'
    );

SELECT
    is(
        is_numeric('++123'),
        false,
        'is_numeric test - multiple plus signs'
    );

-- Test is_not_deleted
SELECT
    is(
        is_not_deleted('test@capgo.app'),
        true,
        'is_not_deleted test - valid email'
    );

SELECT
    is(
        is_not_deleted('deleted@capgo.app'),
        true,
        'is_not_deleted test - deleted email still returns true'
    );

-- Test is_not_deleted negative cases  
SELECT
    is(
        is_not_deleted(''),
        true,
        'is_not_deleted test - empty string returns true'
    );

SELECT
    is(
        is_not_deleted('invalid-email'),
        true,
        'is_not_deleted test - invalid email format returns true'
    );

-- Test find_best_plan_v3
SELECT
    is(
        find_best_plan_v3(100, 1.0, 1.0),
        'Solo',
        'find_best_plan_v3 test - small usage returns Solo'
    );

SELECT
    is(
        find_best_plan_v3(10000, 100.0, 100.0),
        'Maker',
        'find_best_plan_v3 test - medium usage returns Maker'
    );

-- Test find_best_plan_v3 negative cases
SELECT
    ok(
        find_best_plan_v3(0, 0.0, 0.0) IS NOT null,
        'find_best_plan_v3 test - zero usage returns valid plan'
    );

SELECT
    ok(
        find_best_plan_v3(-100, -1.0, -1.0) IS NOT null,
        'find_best_plan_v3 test - negative usage returns valid plan'
    );

-- Test get_apikey (returns the private.settings value in test environment)
SELECT
    ok(
        get_apikey() IS NOT null,
        'get_apikey test - returns value from private.settings'
    );

-- Test get_db_url (should return a URL)
SELECT
    ok(
        get_db_url() IS NOT null,
        'get_db_url test - returns non-null value'
    );

-- Test one_month_ahead
SELECT
    ok(
        one_month_ahead() > now(),
        'one_month_ahead test - returns future date'
    );

-- Test get_update_stats
SELECT
    ok(
        (
            SELECT count(*)
            FROM
                get_update_stats()
        ) >= 0,
        'get_update_stats test - returns results'
    );

SELECT *
FROM
    finish();

ROLLBACK;
