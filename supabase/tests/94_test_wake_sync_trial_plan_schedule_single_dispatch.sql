SET default_transaction_isolation = 'repeatable read';
BEGIN;

SELECT plan(1);

SELECT pgmq.purge_queue('sync_trial_plan_schedule');

-- Wakeups only go through the outbox (20261206170000_drop_pg_net_major); each
-- row carries how many consumer calls it stands for.
CREATE TEMP VIEW test_sync_trial_dispatch AS
SELECT COALESCE(sum(calls), 0)::bigint AS calls
FROM public.http_dispatch_outbox
WHERE target = 'sync_trial_plan_schedule';

-- Backlog above process_function_queue's 10-call ceiling (batch_size 1).
SELECT pgmq.send_batch(
  'sync_trial_plan_schedule',
  ARRAY(
    SELECT pg_catalog.jsonb_build_object(
      'function_name', 'sync_trial_plan_schedule',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'customerId', 'cus_backlog_' || gs::text,
        'trialAt', pg_catalog.to_jsonb(pg_catalog.now())
      )
    )
    FROM generate_series(1, 12) AS gs
  )
);

CREATE TEMP TABLE dispatch_baseline AS
SELECT calls FROM test_sync_trial_dispatch;

SELECT public.wake_sync_trial_plan_schedule(
  'cus_wake_single_dispatch',
  pg_catalog.now() + interval '30 days'
);

SELECT is(
  (SELECT calls FROM test_sync_trial_dispatch) - (SELECT calls FROM dispatch_baseline),
  1::bigint,
  'wake_sync_trial_plan_schedule dispatches exactly one consumer call even with queue backlog'
);

SELECT * FROM finish();

ROLLBACK;
RESET default_transaction_isolation;
