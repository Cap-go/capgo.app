BEGIN;
SELECT plan(13);
SET LOCAL TIME ZONE 'America/Los_Angeles';

SELECT is(
    has_function_privilege('anon', 'public.get_build_time_daily_seconds(timestamptz,timestamptz,uuid,varchar)', 'EXECUTE'),
    false, 'anonymous callers cannot execute the console RPC'
);

-- The app and its org see different totals because deleted apps retain detached logs.
INSERT INTO public.build_logs (org_id, app_id, build_id, platform, created_at, billable_seconds, build_time_unit) VALUES
('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.demo.app', 'daily-start', 'ios', '2024-01-01 00:00Z', 11, 99),
('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.demo.app', 'daily-late', 'ios', '2024-01-01 23:59:59.999999Z', 20, 99),
('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.demo.app', 'daily-end', 'android', '2024-01-02 00:00Z', 7, 99),
('046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.demo.app', 'daily-future', 'ios', '2024-01-02 00:00:00.000001Z', 90, 99),
('046a36ac-e03c-4590-9257-bd6c9dba9ee8', NULL, 'daily-detached', 'ios', '2024-01-01 17:00Z', 12, 99),
('34a8c55d-2d0f-4652-a43f-684c7a9403ac', 'com.test2.app', 'daily-other', 'ios', '2024-01-01 17:00Z', 50, 99);

SELECT tests.authenticate_as('test_user');
SELECT results_eq(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', p_app_id => 'com.demo.app') ORDER BY 1$$,
    $$VALUES (0, 31::numeric), (1, 7::numeric)$$,
    'app totals sum unrounded seconds on UTC days with both bounds inclusive'
);
SELECT results_eq(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', '046a36ac-e03c-4590-9257-bd6c9dba9ee8') ORDER BY 1$$,
    $$VALUES (0, 43::numeric), (1, 7::numeric)$$,
    'org totals include detached logs and exclude another readable org'
);
SELECT lives_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2025-01-01 23:59:59Z', p_app_id => 'com.demo.app')$$,
    'the full 367-date window is valid'
);
SELECT throws_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2025-01-02 00:00Z', p_app_id => 'com.demo.app')$$,
    '22023', 'invalid_window', 'reject a 368th UTC date'
);
SELECT throws_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:01Z', '2024-01-02 00:00Z', p_app_id => 'com.demo.app')$$,
    '22023', 'invalid_window', 'reject a start outside UTC midnight'
);
SELECT throws_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', 'infinity', p_app_id => 'com.demo.app')$$,
    '22023', 'invalid_window', 'reject unbounded dates'
);
SELECT throws_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z')$$,
    '22023', 'invalid_scope', 'require one scope'
);
SELECT throws_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', p_app_id => ' ')$$,
    '22023', 'invalid_scope', 'reject blank app IDs'
);
SELECT throws_ok(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', '046a36ac-e03c-4590-9257-bd6c9dba9ee8', 'com.demo.app')$$,
    '22023', 'invalid_scope', 'reject ambiguous scope'
);

SELECT tests.clear_authentication();
SELECT tests.create_supabase_user('daily_reader', 'daily-reader@example.com');
SELECT tests.authenticate_as('daily_reader');
SELECT is_empty(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', p_app_id => 'com.demo.app')$$,
    'outsiders see no app totals'
);
SELECT is_empty(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', '046a36ac-e03c-4590-9257-bd6c9dba9ee8')$$,
    'outsiders see no org totals'
);

SELECT tests.clear_authentication();
RESET ROLE;
INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
SELECT public.rbac_principal_user(), tests.get_supabase_uid('daily_reader'), r.id, public.rbac_scope_app(),
       a.owner_org, a.id, tests.get_supabase_uid('test_user'), 'Test single app scope', true
FROM public.apps AS a
JOIN public.roles AS r ON r.name = public.rbac_role_app_reader() AND r.scope_type = public.rbac_scope_app()
WHERE a.app_id = 'com.demo.app';

SELECT tests.authenticate_as('daily_reader');
SELECT results_eq(
    $$SELECT * FROM public.get_build_time_daily_seconds('2024-01-01 00:00Z', '2024-01-02 00:00Z', '046a36ac-e03c-4590-9257-bd6c9dba9ee8') ORDER BY 1$$,
    $$VALUES (0, 31::numeric), (1, 7::numeric)$$,
    'org aggregation includes only rows visible to the app reader'
);
SELECT * FROM finish();
ROLLBACK;
