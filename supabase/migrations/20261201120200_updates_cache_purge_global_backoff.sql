-- A failed purge batch (Cloudflare 429) only requeued its own apps at the
-- Retry-After: every other drain (each wakeup and each handler nudge starts
-- one) went on claiming a batch per second and calling the rate-limited purge
-- API, so the quota never recovered and the queue stopped draining (prod
-- 2026-12-01: hundreds of due apps, thousands of 429s a minute).
--
-- A failed ack now also moves the shared claim throttle to the end of that
-- Retry-After window: claim_updates_cache_purge answers 'throttled' to every
-- drain until then (its check is last_claim_at > now() - 1 second). Same
-- signature as 20261005165952_plugin_edge_cache_earlier_repurge.
CREATE OR REPLACE FUNCTION public.ack_updates_cache_purge(
  p_lease_token uuid,
  p_success boolean,
  p_retry_after_seconds integer DEFAULT 5
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_retry interval := pg_catalog.make_interval(secs => GREATEST(LEAST(p_retry_after_seconds, 300), 1));
BEGIN
  IF p_success THEN
    WITH done AS (
      DELETE FROM public.updates_cache_purge_pending
      WHERE lease_token = p_lease_token
      RETURNING app_id, scope, initial
    )
    INSERT INTO public.updates_cache_purge_pending (app_id, scope, due_at, initial)
    SELECT pairs.app_id, pairs.scope, v_now + delays.delay, false
    FROM (SELECT DISTINCT app_id, scope FROM done WHERE initial) AS pairs
    CROSS JOIN (VALUES
      (interval '3 seconds'), (interval '10 seconds'), (interval '60 seconds'), (interval '180 seconds')
    ) AS delays (delay);
  ELSE
    UPDATE public.updates_cache_purge_pending
    SET lease_token = NULL,
        leased_until = NULL,
        due_at = v_now + v_retry
    WHERE lease_token = p_lease_token;

    -- Pause every drain until the window ends: the claim throttle treats a
    -- last_claim_at within 1 second of now as "too soon", so a value of
    -- (end - 1 second) blocks claims until the end of the window.
    UPDATE public.updates_cache_purge_state
    SET last_claim_at = GREATEST(last_claim_at, v_now + v_retry - interval '1 second')
    WHERE id;
  END IF;
END;
$$;

ALTER FUNCTION public.ack_updates_cache_purge(uuid, boolean, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ack_updates_cache_purge(uuid, boolean, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ack_updates_cache_purge(uuid, boolean, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ack_updates_cache_purge(uuid, boolean, integer) TO service_role;
