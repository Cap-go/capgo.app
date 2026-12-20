BEGIN;
SELECT plan(10);

SELECT ok(NOT has_table_privilege('authenticated', 'public.trial_schedule_recovery', 'INSERT'), 'users cannot queue billing recovery');
SELECT ok(NOT has_function_privilege('anon', 'public.sweep_trial_schedule_recovery()', 'EXECUTE'), 'anonymous callers cannot run the sweeper');

INSERT INTO public.trial_schedule_recovery (customer_id, billing_account, retry_at)
VALUES ('cus_test_trial_recovery', 'us', now() - interval '1 minute');
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_trial_recovery'), 1::bigint, 'one fresh sync is queued');
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_trial_recovery'), 1::bigint, 'no duplicate before the next retry');
UPDATE public.trial_schedule_recovery SET retry_at = now() WHERE customer_id = 'cus_test_trial_recovery';
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_trial_recovery'), 2::bigint, 'unacknowledged recovery survives a previous delivery');
INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, committed, retry_at)
VALUES ('cus_test_late_recovery', gen_random_uuid(), 'us', false, now());
SELECT public.sweep_trial_schedule_recovery();
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_test_late_recovery'), 1::bigint, 'late reversal gets one retry independent of activation');
SELECT is((SELECT billing_account FROM public.trial_activation_receipts WHERE customer_id = 'cus_test_late_recovery'), 'us', 'late recovery retains the original account without stripe_info');
INSERT INTO public.stripe_info (customer_id, product_id, billing_account)
SELECT 'cus_deleted_trial', stripe_id, 'ee' FROM public.plans WHERE stripe_id IS NOT NULL LIMIT 1;
INSERT INTO public.orgs (id, name, created_by, management_email, customer_id)
SELECT 'be391b70-bb80-40eb-9244-25fcc730e641', 'Trial deletion test', id, 'test@example.com', 'cus_deleted_trial'
FROM public.users LIMIT 1;
INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, org_id)
VALUES ('cus_deleted_trial', gen_random_uuid(), 'ee', 'be391b70-bb80-40eb-9244-25fcc730e641');
DELETE FROM public.orgs WHERE id = 'be391b70-bb80-40eb-9244-25fcc730e641';
DELETE FROM public.stripe_info WHERE customer_id = 'cus_deleted_trial';
DELETE FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_deleted_trial';
SELECT ok((SELECT committed AND deleted_at IS NOT NULL AND retry_at IS NOT NULL FROM public.trial_activation_receipts WHERE customer_id = 'cus_deleted_trial'), 'deletion arms durable cleanup for committed trials');
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_deleted_trial'), 1::bigint, 'deleted trial is queued for cancellation');
UPDATE public.trial_activation_receipts SET retry_at = now() WHERE customer_id = 'cus_deleted_trial';
SELECT public.sweep_trial_schedule_recovery();
SELECT is((SELECT count(*) FROM pgmq.q_sync_trial_plan_schedule WHERE message #>> '{payload,customerId}' = 'cus_deleted_trial'), 2::bigint, 'deletion cleanup survives exhausted queue attempts');
SELECT * FROM finish();
ROLLBACK;
