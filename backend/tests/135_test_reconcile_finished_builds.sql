-- Finished builds are recorded by a 2-minute tick; timeouts, orphans and
-- missing jobs stay on the 15-minute tick.
BEGIN;

SELECT plan(5);

SELECT is(
    (
        SELECT payload FROM public.cron_tasks
        WHERE
            name = 'reconcile_build_status'
            AND enabled AND task_type = 'queue' AND minute_interval = 2
            AND target = 'cron_reconcile_build_status'
    ),
    '{"function_name": "cron_reconcile_build_status", "payload": {"finished_only": true}}'::jsonb,
    'the 2-minute tick only asks for finished builds'
);

SELECT ok(
    EXISTS (
        SELECT 1 FROM public.cron_tasks
        WHERE
            name = 'reconcile_build_status_full'
            AND enabled AND task_type = 'queue' AND minute_interval = 15
            AND target = 'cron_reconcile_build_status'
            AND payload IS NULL
    ),
    'the full reconciliation still runs every 15 minutes'
);

SELECT ok(
    (SELECT id FROM public.cron_tasks WHERE name = 'reconcile_build_status')
    < (
        SELECT id FROM public.cron_tasks
        WHERE name = 'reconcile_build_status_queue'
    ),
    'the 2-minute tick is sent before the queue is processed in the same run'
);

SELECT pgmq.purge_queue('cron_reconcile_build_status');

-- Both schedules are due, twice, with nothing consumed in between.
SELECT public.enqueue_cron_tick(
    task.target,
    COALESCE(task.payload, jsonb_build_object('function_name', task.target))
)
FROM public.cron_tasks AS task
CROSS JOIN generate_series(1, 2)
WHERE task.target = 'cron_reconcile_build_status';

SELECT is(
    (SELECT count(*)::int FROM pgmq.q_cron_reconcile_build_status),
    2,
    'unread ticks do not pile up: at most one of each kind waits'
);

SELECT is(
    (
        SELECT count(*)::int FROM pgmq.q_cron_reconcile_build_status
        WHERE message -> 'payload' ->> 'finished_only' = 'true'
    ),
    1,
    'a waiting full tick does not hide the finished-builds tick'
);

SELECT * FROM finish(); -- noqa: AM04

ROLLBACK;
