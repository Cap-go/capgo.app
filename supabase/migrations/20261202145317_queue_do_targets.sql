-- Per-queue switch: send a queue's wakeups to its Queue Durable Object
-- (QueueConsumer in the API worker) instead of /triggers/queue_consumer/sync.
--
-- Empty by default, so nothing changes until a queue is listed. Insert a queue
-- name to switch it on, delete the row to switch it back.
--
-- Only wakeups that go through public.http_dispatch_outbox can be switched:
-- the QueueDispatcher Durable Object reads this table when it claims them
-- (see HTTP_DISPATCH_CLAIM_SQL). A queue whose wakeups still go through pg_net
-- (http_dispatch_targets does not route it) ignores this table, so self-hosted
-- and local installs are unaffected.

CREATE TABLE public.queue_do_targets (
  queue_name text PRIMARY KEY CHECK (queue_name <> ''),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

COMMENT ON TABLE public.queue_do_targets IS
'pgmq queues whose outbox wakeups the QueueDispatcher sends to the QueueConsumer Durable Object instead of /triggers/queue_consumer/sync.';

ALTER TABLE public.queue_do_targets OWNER TO postgres;
ALTER TABLE public.queue_do_targets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Deny all direct access"
ON public.queue_do_targets
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
REVOKE ALL ON TABLE public.queue_do_targets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.queue_do_targets TO service_role;
