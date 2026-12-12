BEGIN;
SELECT plan(5);

SELECT ok(NOT has_table_privilege('authenticated', 'public.trial_schedule_recovery', 'INSERT'), 'users cannot queue billing recovery');
SELECT ok(NOT has_function_privilege('anon', 'public.sweep_trial_schedule_recovery()', 'EXECUTE'), 'anonymous callers cannot run the sweeper');

INSERT INTO public.trial_schedule_recovery (customer_id, retry_at)
VALUES ('cus_test_trial_recovery', now() - interval '1 minute');
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_trial_recovery'), 1::bigint, 'one fresh sync is queued');
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_trial_recovery'), 1::bigint, 'no duplicate before the next retry');
UPDATE public.trial_schedule_recovery SET retry_at = now() WHERE customer_id = 'cus_test_trial_recovery';
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_trial_recovery'), 2::bigint, 'unacknowledged recovery survives a previous delivery');
SELECT * FROM finish();
ROLLBACK;
