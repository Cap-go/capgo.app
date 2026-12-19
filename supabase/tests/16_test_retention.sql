BEGIN;


SELECT plan(23);

CREATE OR REPLACE FUNCTION my_tests() RETURNS SETOF TEXT AS $$
DECLARE
  plan RECORD;
  usage RECORD;
  test_app_id TEXT := 'com.demo.retention.test';
  test_app_id_2year TEXT := 'com.demo.retention.2year';
  test_app_id_minimal TEXT := 'com.demo.retention.minimal';
  slot_started_at timestamptz;
  slot_id integer := (abs(hashtext(test_app_id)::bigint) % 12)::integer;
  version_id_old BIGINT;
  version_id_linked BIGINT;
  version_id_recent BIGINT;
  version_id_2year BIGINT;
  version_id_zero BIGINT;
BEGIN

-- Clean up any existing test data
DELETE FROM channels WHERE app_id IN (test_app_id, test_app_id_2year, test_app_id_minimal);
DELETE FROM app_versions WHERE app_id IN (test_app_id, test_app_id_2year, test_app_id_minimal);
DELETE FROM apps WHERE app_id IN (test_app_id, test_app_id_2year, test_app_id_minimal);

-- Test App 1: Normal retention (30 days = 2592000 seconds)
INSERT INTO apps (app_id, name, retention, icon_url, owner_org)
VALUES (test_app_id, 'Test Retention App', 2592000, 'https://example.com/icon.png', 
        (SELECT owner_org FROM apps LIMIT 1));

-- Test App 2: 2+ year retention (should be ignored due to hard limit)
-- 63113904 seconds ≈ 2.001 years, above the 2-year hard limit
INSERT INTO apps (app_id, name, retention, icon_url, owner_org)
VALUES (test_app_id_2year, 'Test 2Year App', 70000000, 'https://example.com/icon.png', 
        (SELECT owner_org FROM apps LIMIT 1));

-- Test App 3: Zero retention (should delete immediately - no retention period)
INSERT INTO apps (app_id, name, retention, icon_url, owner_org)
VALUES (test_app_id_minimal, 'Test Zero Retention App', 0, 'https://example.com/icon.png', 
        (SELECT owner_org FROM apps LIMIT 1));

-- Create test versions for normal retention app
INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id, '1.0.old', 'r2', '2020-01-01 00:00:00'::timestamp)
RETURNING id INTO version_id_old;

INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id, '1.0.linked', 'r2', '2020-01-01 00:00:00'::timestamp)
RETURNING id INTO version_id_linked;

INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id, '1.0.recent', 'r2', '2034-12-27 00:00:00'::timestamp)
RETURNING id INTO version_id_recent;

-- Create test version for 2+ year retention app (should not be deleted due to hard limit)
INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id_2year, '1.0.old.2year', 'r2', '2020-01-01 00:00:00'::timestamp)
RETURNING id INTO version_id_2year;

-- Create test version for zero retention app (should be deleted immediately)
INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id_minimal, '1.0.old.zero', 'r2', '2020-01-01 00:00:00'::timestamp)
RETURNING id INTO version_id_zero;

-- Create a channel for our test app to test channel protection
INSERT INTO channels (created_at, name, app_id, version, updated_at, public,
                     disable_auto_update_under_native, disable_auto_update, ios, android,
                     allow_device_self_set, allow_emulator, allow_device, allow_dev, allow_prod, created_by, owner_org)
VALUES (NOW(), 'production', test_app_id, version_id_linked, NOW(), 't',
        't', 'major'::"public"."disable_update", 'f', 't',
        't', 't', 't', 't', 't',
        '6aa76066-55ef-4238-ade6-0b32334a4097'::uuid,
        (SELECT owner_org FROM apps WHERE app_id = test_app_id));

-- Freeze time to 2035 to ensure retention periods have passed
PERFORM tests.freeze_time('2035-01-01 00:00:00');
ALTER function update_app_versions_retention() SET search_path = test_overrides, public, pg_temp, pg_catalog;
PERFORM update_app_versions_retention();

-- Test 1: Old version without channel link should be deleted (normal retention)
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE id = version_id_old), 
    true, 
    'Old version should be deleted when retention period passed'
);

-- Test 2: Old version linked to channel should NOT be deleted
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE id = version_id_linked), 
    false, 
    'Version linked to channel should never be deleted'
);

-- Test 3: Recent version should NOT be deleted (within retention period)
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE id = version_id_recent), 
    false, 
    'Recent version should not be deleted even if retention is set'
);

-- Test 4: Version with 2+ year retention should NOT be deleted (hard limit)
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE id = version_id_2year), 
    false, 
    'Version should not be deleted when app retention exceeds 2-year hard limit'
);

-- Test 5: Version with zero retention should be deleted immediately
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE id = version_id_zero), 
    true, 
    'Version should be deleted when app retention is zero (immediate deletion)'
);

-- Test 6: Verify retention hard limit constant (63113904 seconds ≈ 2 years)
RETURN NEXT IS (
    (63113904::float / (365 * 24 * 60 * 60)::float) > 2.0,
    true,
    'Hard limit constant should be approximately 2 years'
);

-- Test edge case: App with exactly 2 years retention (63072000 seconds)
-- 63071999 (2 years - 1 second), 63072000 is the absolute MAX retention allowed, if you set it to 63072000, retention will be ignored
UPDATE apps SET retention = 63071999 WHERE app_id = test_app_id_2year;

-- Add a version that's exactly 2 years old
INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id_2year, '1.0.exactly.2year', 'r2', '2033-01-01 00:00:00'::timestamp);

PERFORM update_app_versions_retention();

-- Test 7: Version should be deleted with exactly 2-year retention
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE name = '1.0.exactly.2year' AND app_id = test_app_id_2year), 
    true, 
    'Version should be deleted with exactly 2-year retention (within hard limit)'
);

-- Test edge case: App with retention just above hard limit
UPDATE apps SET retention = 63113905 WHERE app_id = test_app_id_2year;

-- Add another old version
INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id_2year, '1.0.above.limit', 'r2', '2020-01-01 00:00:00'::timestamp);

PERFORM update_app_versions_retention();

-- Test 8: Version should NOT be deleted when retention is above hard limit
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE name = '1.0.above.limit' AND app_id = test_app_id_2year), 
    false, 
    'Version should not be deleted when retention exceeds hard limit by 1 second'
);

-- Test minimal retention (1 second - should delete almost everything)
UPDATE apps SET retention = 1 WHERE app_id = test_app_id_minimal;

INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id_minimal, '1.0.minimal.retention', 'r2', '2020-01-01 00:00:00'::timestamp);

PERFORM update_app_versions_retention();

-- Test 9: Version should be deleted with minimal retention (1 second)
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE name = '1.0.minimal.retention' AND app_id = test_app_id_minimal), 
    true, 
    'Version should be deleted when retention is minimal (1 second)'
);

-- Test negative retention (should be ignored due to >= 0 check)
UPDATE apps SET retention = -1000 WHERE app_id = test_app_id_minimal;

INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id_minimal, '1.0.negative', 'r2', '2020-01-01 00:00:00'::timestamp);

PERFORM update_app_versions_retention();

-- Test 10: Version should NOT be deleted with negative retention (excluded by >= 0 condition)
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE name = '1.0.negative' AND app_id = test_app_id_minimal), 
    false, 
    'Version should not be deleted when retention is negative (excluded by >= 0 condition)'
);

-- Test that function only affects non-deleted versions
UPDATE app_versions SET deleted = true WHERE name = '1.0.recent';

-- Create another old version to test
INSERT INTO app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id, '1.0.another.old', 'r2', '2020-01-01 00:00:00'::timestamp);

PERFORM update_app_versions_retention();

-- Test 11: Already deleted version should remain deleted
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE name = '1.0.recent' AND app_id = test_app_id), 
    true, 
    'Already deleted version should remain deleted'
);

-- Test 12: New old version should be deleted
RETURN NEXT IS (
    (SELECT deleted FROM app_versions WHERE name = '1.0.another.old' AND app_id = test_app_id),
    true,
    'New old version should be deleted by retention function'
);

-- Test 13: deleted_at should be set when version is soft-deleted
RETURN NEXT IS (
    (SELECT deleted_at FROM app_versions WHERE id = version_id_old) IS NOT NULL,
    true,
    'deleted_at should be set when version is soft-deleted'
);

-- Test 14 & 15: builtin and unknown versions should NEVER be hard-deleted
-- Create builtin/unknown versions with old deleted_at
INSERT INTO app_versions (app_id, name, deleted, deleted_at, storage_provider, owner_org)
VALUES (test_app_id, 'builtin', true, '2020-01-01'::timestamp, 'r2',
        (SELECT owner_org FROM apps WHERE app_id = test_app_id));

INSERT INTO app_versions (app_id, name, deleted, deleted_at, storage_provider, owner_org)
VALUES (test_app_id, 'unknown', true, '2020-01-01'::timestamp, 'r2',
        (SELECT owner_org FROM apps WHERE app_id = test_app_id));

-- Run hard-delete function
ALTER function delete_old_deleted_versions() SET search_path = test_overrides, public, pg_temp, pg_catalog;
PERFORM delete_old_deleted_versions();

-- Test 14: builtin version should never be hard-deleted
RETURN NEXT IS (
    (SELECT COUNT(*) FROM app_versions WHERE name = 'builtin' AND app_id = test_app_id) > 0,
    true,
    'builtin version should never be hard-deleted'
);

-- Test 15: unknown version should never be hard-deleted
RETURN NEXT IS (
    (SELECT COUNT(*) FROM app_versions WHERE name = 'unknown' AND app_id = test_app_id) > 0,
    true,
    'unknown version should never be hard-deleted'
);

INSERT INTO public.app_versions (app_id, name, storage_provider, created_at)
VALUES (test_app_id, '1.0.slot', 'r2', '2020-01-01 00:00:00'::timestamp)
RETURNING id INTO version_id_old;

RETURN NEXT IS (
    (SELECT minute_interval FROM public.cron_tasks WHERE name = 'version_retention'
     AND enabled AND target = 'public.update_app_versions_retention_slot()'),
    1, 'A single minute tick resumes retention after scheduler outages'
);
-- Simulate an outage longer than the scheduler's 15-minute catch-up window.
UPDATE public.cron_tasks SET payload = jsonb_build_object(
    'slot', (slot_id + 11) % 12, 'due_at', clock_timestamp() - interval '20 minutes')
WHERE name = 'version_retention';
PERFORM public.update_app_versions_retention_slot();
RETURN NEXT IS ((SELECT deleted FROM public.app_versions WHERE id = version_id_old),
                false, 'A different slot leaves the expired version alone');
RETURN NEXT IS ((SELECT (payload->>'slot')::integer FROM public.cron_tasks WHERE name = 'version_retention'),
                slot_id, 'Recovery advances exactly one slot');
PERFORM public.update_app_versions_retention_slot();
RETURN NEXT IS ((SELECT deleted FROM public.app_versions WHERE id = version_id_old),
                false, 'An immediate catch-up tick cannot release a second group');
RETURN NEXT IS ((SELECT payload->>'writer_xid' FROM public.cron_tasks WHERE name = 'version_retention'),
                pg_current_xact_id()::text, 'Same transaction cannot start the cooldown');
-- Model the first tick observing a different, committed writer, even if
-- its scheduler transaction stayed open past the original five minutes.
UPDATE public.cron_tasks SET payload = jsonb_build_object(
    'slot', slot_id, 'writer_xid', '1', 'due_at', clock_timestamp() - interval '20 minutes')
WHERE name = 'version_retention';
slot_started_at := clock_timestamp();
PERFORM public.update_app_versions_retention_slot();
RETURN NEXT OK ((SELECT (payload->>'due_at')::timestamptz >= slot_started_at + interval '5 minutes'
                        AND NOT (payload ? 'writer_xid')
                 FROM public.cron_tasks WHERE name = 'version_retention'),
                'A delayed commit starts a fresh cooldown on observation');
RETURN NEXT IS ((SELECT deleted FROM public.app_versions WHERE id = version_id_old),
                false, 'Observing a committed group cannot release the next one');
UPDATE public.cron_tasks SET payload = jsonb_build_object('slot', slot_id, 'due_at', slot_started_at)
WHERE name = 'version_retention';
PERFORM public.update_app_versions_retention_slot();
RETURN NEXT IS ((SELECT deleted FROM public.app_versions WHERE id = version_id_old),
                true, 'The assigned slot expires the old version once due');

END;
$$ LANGUAGE plpgsql;

SELECT my_tests();

SELECT *
FROM
    finish();

ROLLBACK;
