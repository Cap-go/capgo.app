-- Record finished cloud builds within about 2 minutes instead of up to 20.
--
-- The 15-minute tick keeps doing everything it does today: sync, build
-- timeouts, orphans and missing builder jobs. It only moves to a new row.
-- The new 2-minute tick asks for `finished_only`: it records builds the
-- builder reports as finished and writes nothing for the others.
--
-- The 2-minute tick stays on the existing row on purpose: tasks run in id
-- order, so its message is sent just before reconcile_build_status_queue wakes
-- the consumer. With a higher id it would wait one more minute.
INSERT INTO public.cron_tasks (name, description, task_type, target, minute_interval, enabled)
SELECT
  'reconcile_build_status_full',
  'Send the full build status reconciliation job to queue every 15 minutes',
  task_type,
  target,
  15,
  enabled
FROM public.cron_tasks
WHERE name = 'reconcile_build_status'
ON CONFLICT (name) DO NOTHING;

UPDATE public.cron_tasks
SET description = 'Send the finished builds reconciliation job to queue every 2 minutes',
    minute_interval = 2,
    payload = '{"function_name": "cron_reconcile_build_status", "payload": {"finished_only": true}}'::jsonb,
    updated_at = now()
WHERE name = 'reconcile_build_status';
