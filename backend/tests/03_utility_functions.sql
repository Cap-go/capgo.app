BEGIN;

SELECT plan(3);

-- Test convert_number_to_percent
SELECT
    is(
        convert_number_to_percent(50, 100),
        50.0::double precision,
        'convert_number_to_percent test - valid input'
    );

SELECT
    is(
        convert_number_to_percent(150, 100),
        150.0::double precision,
        'convert_number_to_percent test - input exceeds max'
    );

SELECT
    is(
        convert_number_to_percent(50, 0),
        0.0::double precision,
        'convert_number_to_percent test - zero max value'
    );

SELECT *
FROM
    finish();

ROLLBACK;
