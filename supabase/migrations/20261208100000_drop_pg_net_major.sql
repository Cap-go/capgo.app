-- Capgo 25 (breaking): queue wakeups go only through the outbox; drop pg_net.
--
-- 20261125134644_drop_pg_net did this once and 20261130151526_restore_pg_net
-- brought pg_net back so self-hosted Supabase installs kept working on a minor
-- update. This major removes it for good: Capgo Cloud has routed every target
-- ('*') to the outbox since 2026-10-27, and the Docker Compose self-host stack
-- does too. Every install now needs the API worker's QueueDispatcher Durable
-- Object to drain public.http_dispatch_outbox.
--
-- pgmq and pg_cron are unchanged: only the HTTP wakeup that tells a consumer to
-- run lost its pg_net path.

-- Same signature, so callers (process_function_queue, wake_updates_cache_purge,
-- wake_plugin_state_sync, wake_sync_trial_plan_schedule,
-- wake_cron_bandwidth_zone_queue) stay as they are. p_headers is unused: the
-- dispatcher attaches its own API secret, so the secret is never stored.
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

  INSERT INTO public.http_dispatch_outbox (target, url, body, timeout_ms, calls)
  VALUES (p_target, p_url, p_body, p_timeout_ms, p_calls);
END;
$$;

ALTER FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.http_dispatch_post(text, text, jsonb, jsonb, integer, integer) TO service_role;

-- The routing switch has nothing left to switch.
DROP TABLE IF EXISTS public.http_dispatch_targets;

-- Hourly truncate of pg_net's response table.
DELETE FROM public.cron_tasks WHERE name = 'cleanup_net_http_response';
DROP FUNCTION IF EXISTS public.cleanup_net_http_response();
-- Helper that deletes one pg_net response row.
DROP FUNCTION IF EXISTS public.delete_http_response(bigint);

-- No CASCADE: if anything still depends on pg_net, this migration fails
-- instead of silently dropping it.
DROP EXTENSION IF EXISTS pg_net;
