SET default_transaction_isolation = 'repeatable read';
BEGIN;

SELECT plan(2);

-- A running local dispatcher (`bun run backend`) routes '*'; this test needs
-- the default pg_net path, and the transaction rolls this back.
DELETE FROM public.http_dispatch_targets;

SELECT pgmq.purge_queue('sync_trial_plan_schedule');

CREATE TEMP VIEW test_sync_trial_dispatch AS
SELECT count(*) AS requests
FROM net.http_request_queue
WHERE
  pg_catalog.convert_from(body, 'utf8')::jsonb ->> 'queue_name'
  = 'sync_trial_plan_schedule';

CREATE TEMP TABLE dispatch_baseline AS
SELECT requests FROM test_sync_trial_dispatch;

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

CREATE TEMP TABLE outbox_baseline AS
SELECT COALESCE(sum(calls), 0)::bigint AS calls
FROM public.http_dispatch_outbox
WHERE target = 'sync_trial_plan_schedule';

SELECT public.wake_sync_trial_plan_schedule(
  'cus_wake_single_dispatch',
  pg_catalog.now() + interval '30 days'
);

SELECT is(
  (SELECT requests FROM test_sync_trial_dispatch) - (SELECT requests FROM dispatch_baseline),
  1::bigint,
  'wake_sync_trial_plan_schedule dispatches exactly one consumer call even with queue backlog'
);

SELECT is(
  (
    SELECT COALESCE(sum(calls), 0)::bigint
    FROM public.http_dispatch_outbox
    WHERE target = 'sync_trial_plan_schedule'
  ) - (SELECT calls FROM outbox_baseline),
  0::bigint,
  'wake_sync_trial_plan_schedule does not fan out through the outbox on the pg_net path'
);

SELECT * FROM finish();

ROLLBACK;
RESET default_transaction_isolation;