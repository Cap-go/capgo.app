-- Every pgmq queue now runs on its Queue Durable Object (QueueConsumer in the
-- API worker), so the per-queue switch added by 20261202145317_queue_do_targets
-- has nothing left to choose: the QueueDispatcher sends every queue wakeup it
-- claims from public.http_dispatch_outbox to the Durable Object, and
-- /triggers/queue_consumer/sync is gone.
--
-- No CASCADE: nothing in the database reads this table (only the claim SQL in
-- the Worker did), so a hidden dependency fails loudly instead of being dropped.
--
-- Emergency rollback to /sync (docs/durable-objects.md): recreate the table
-- from 20261202145317_queue_do_targets.sql, redeploy the previous `triggers`
-- Edge Function, then roll the API worker back. Rolling the worker back alone
-- stops every queue, because the previous claim SQL reads this table.

DROP TABLE public.queue_do_targets;
