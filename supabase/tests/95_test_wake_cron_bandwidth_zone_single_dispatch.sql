SET default_transaction_isolation = 'repeatable read';
BEGIN;

SELECT plan(3);

DELETE FROM public.http_dispatch_targets;

SELECT pgmq.purge_queue('cron_bandwidth_zone');

CREATE TEMP VIEW test_cron_bandwidth_zone_dispatch AS
SELECT count(*) AS requests
FROM net.http_request_queue
WHERE
  pg_catalog.convert_from(body, 'utf8')::jsonb ->> 'queue_name'
  = 'cron_bandwidth_zone';

SELECT pgmq.send_batch(
  'cron_bandwidth_zone',
  ARRAY(
    SELECT pg_catalog.jsonb_build_object(
      'function_name', 'cron_bandwidth_zone',
      'function_type', 'cloudflare',
      'payload', pg_catalog.jsonb_build_object(
        'date', '2026-11-28',
        'apps', pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object('app_id', 'com.test.backlog.' || gs::text)
        )
      )
    )
    FROM generate_series(1, 12) AS gs
  )
);

CREATE TEMP TABLE outbox_baseline AS
SELECT COALESCE(sum(calls), 0)::bigint AS calls
FROM public.http_dispatch_outbox
WHERE target = 'cron_bandwidth_zone';

CREATE TEMP TABLE dispatch_baseline_pf AS
SELECT requests FROM test_cron_bandwidth_zone_dispatch;

SELECT public.process_function_queue('cron_bandwidth_zone', 2);

SELECT cmp_ok(
  (SELECT requests FROM test_cron_bandwidth_zone_dispatch) - (SELECT requests FROM dispatch_baseline_pf),
  '>=',
  2::bigint,
  'process_function_queue fans out multiple consumer calls with backlog (batch_size 2)'
);

CREATE TEMP TABLE dispatch_baseline_wake AS
SELECT requests FROM test_cron_bandwidth_zone_dispatch;

SELECT public.wake_cron_bandwidth_zone_queue();

SELECT is(
  (SELECT requests FROM test_cron_bandwidth_zone_dispatch) - (SELECT requests FROM dispatch_baseline_wake),
  1::bigint,
  'wake_cron_bandwidth_zone_queue dispatches exactly one consumer call even with queue backlog'
);

SELECT is(
  (
    SELECT COALESCE(sum(calls), 0)::bigint
    FROM public.http_dispatch_outbox
    WHERE target = 'cron_bandwidth_zone'
  ) - (SELECT calls FROM outbox_baseline),
  0::bigint,
  'wake_cron_bandwidth_zone_queue does not fan out through the outbox on the pg_net path'
);

SELECT * FROM finish();

ROLLBACK;
RESET default_transaction_isolation;