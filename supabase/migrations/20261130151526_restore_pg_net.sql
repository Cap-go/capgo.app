-- Bring pg_net back: undo 20261125134644_drop_pg_net.
--
-- Dropping pg_net made every install depend on the API worker's QueueDispatcher
-- to wake the queue consumers, which breaks self-hosted Supabase-only installs
-- on a minor update. This restores the routing from
-- 20261027220420_durable_object_http_dispatch: http_dispatch_post() calls
-- net.http_post by default, and targets listed in http_dispatch_targets (a queue
-- name, or '*' for all) go to http_dispatch_outbox for the QueueDispatcher.
--
-- Every statement is idempotent, so the migration is safe both where the drop
-- ran (prod, fresh installs, updated self-hosts) and on a database that still
-- has these objects.

CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE TABLE IF NOT EXISTS public.http_dispatch_targets (
  target text PRIMARY KEY CHECK (target <> ''),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

COMMENT ON TABLE public.http_dispatch_targets IS
'Dispatch targets (queue names, or * for all) whose HTTP wakeups go to http_dispatch_outbox instead of pg_net.';

ALTER TABLE public.http_dispatch_targets OWNER TO postgres;
ALTER TABLE public.http_dispatch_targets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Deny all direct access" ON public.http_dispatch_targets;
CREATE POLICY "Deny all direct access"
ON public.http_dispatch_targets
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
REVOKE ALL ON TABLE public.http_dispatch_targets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.http_dispatch_targets TO service_role;

-- Keep a database on the QueueDispatcher when one is already draining its
-- outbox. Before the drop, Capgo Cloud's '*' route was a row inserted by hand,
-- and the drop removed it with the table; recreating the table empty would move
-- prod back to pg_net. "Draining" needs positive evidence that a dispatcher
-- claimed rows (claims delete them): the outbox identity is at least 100 ahead
-- of the rows still there. And no wakeup may have waited more than 5 minutes
-- (the dispatcher claims every second). A fresh install never wrote to the
-- outbox, and a self-host without the API worker only has rows nobody claimed
-- (old ones, or a few seconds old if it applies the drop and this migration in
-- one update), so both get pg_net back. It is an inference from identity gaps:
-- 100+ rolled-back outbox inserts can look like claims, and right after a
-- crash (the outbox is unlogged, so its identity restarts) a healthy dispatcher
-- may not have claimed 100 rows yet. Either way the fix is one row in
-- http_dispatch_targets.
DO $$
DECLARE
  outbox_ids bigint;
BEGIN
  EXECUTE pg_catalog.format(
    'SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM %s',
    pg_catalog.pg_get_serial_sequence('public.http_dispatch_outbox', 'id')
  )
  INTO outbox_ids;

  IF outbox_ids - (SELECT count(*) FROM public.http_dispatch_outbox) >= 100 AND NOT EXISTS (
    SELECT 1
    FROM public.http_dispatch_outbox
    WHERE created_at < pg_catalog.clock_timestamp() - INTERVAL '5 minutes'
  ) THEN
    INSERT INTO public.http_dispatch_targets (target) VALUES ('*')
    ON CONFLICT (target) DO NOTHING;
  END IF;
END;
$$;

-- Same body as 20261027220420_durable_object_http_dispatch. Headers are only
-- used by pg_net: the Durable Object adds its own API secret, so the secret is
-- never stored in the outbox.
CREATE OR REPLACE FUNCTION public.http_dispatch_post(
  "p_target" text,
  "p_url" text,
  "p_headers" jsonb,
  "p_body" jsonb,
  "p_timeout_ms" integer,
  "p_calls" integer DEFAULT 1
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF p_calls < 1 THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.http_dispatch_targets t
    WHERE t.target IN (p_target, '*')
  ) THEN
    INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
    VALUES (p_target, p_url, p_body, p_timeout_ms, p_calls);
    RETURN;
  END IF;

  FOR i IN 1..p_calls LOOP
    PERFORM net.http_post(
      url := p_url,
      headers := p_headers,
      body := p_body,
      timeout_milliseconds := p_timeout_ms
    );
  END LOOP;
END;
$$;

ALTER FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) TO service_role;

-- Hourly truncate of pg_net's response table, as in
-- 20260722082019_fix_supabase_swap_memory.
CREATE OR REPLACE FUNCTION public.cleanup_net_http_response() RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  -- Responses are only used for short-lived async HTTP debugging.
  -- Truncate reclaims disk; row deletes do not.
  TRUNCATE TABLE net._http_response;
  RAISE NOTICE 'cleanup_net_http_response: truncated net._http_response';
END;
$$;

ALTER FUNCTION public.cleanup_net_http_response() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.cleanup_net_http_response() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cleanup_net_http_response() FROM anon, authenticated;
GRANT ALL ON FUNCTION public.cleanup_net_http_response() TO service_role;

INSERT INTO public.cron_tasks (
  name,
  description,
  task_type,
  target,
  batch_size,
  payload,
  second_interval,
  minute_interval,
  hour_interval,
  run_at_hour,
  run_at_minute,
  run_at_second,
  run_on_dow,
  run_on_day,
  enabled
)
VALUES (
  'cleanup_net_http_response',
  'Truncate net._http_response so pg_net response history cannot bloat disk/RAM',
  'function',
  'public.cleanup_net_http_response()',
  NULL,
  NULL,
  NULL,
  NULL,
  1,
  NULL,
  5,
  NULL,
  NULL,
  NULL,
  true
)
ON CONFLICT (name) DO NOTHING;

-- Baseline helper that deletes one pg_net response row.
CREATE OR REPLACE FUNCTION public.delete_http_response(request_id bigint) RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  DELETE FROM net._http_response
  WHERE id = request_id;
END;
$$;

ALTER FUNCTION public.delete_http_response(bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_http_response(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.delete_http_response(bigint) FROM anon, authenticated;
GRANT ALL ON FUNCTION public.delete_http_response(bigint) TO service_role;
