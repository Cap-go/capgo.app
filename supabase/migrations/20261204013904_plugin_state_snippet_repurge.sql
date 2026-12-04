-- Follow-up snippet-only re-purges for plugin_state publications.
--
-- An in-flight worker response that read an app's previous plugin_state
-- document right before a publication purge can reach the snippet after that
-- purge and write a stale snippet answer (or shared KV on-prem/plan cache).
-- Re-purging `plugin_state` itself would also evict newly prewarmed worker
-- documents and re-trigger prewarms; instead, acknowledging any `plugin_state`
-- purge schedules follow-up `plugin_state_snippet` purges (+3s / +10s / +30s)
-- that only evict snippet entries tagged with `capgo-plugin-state-<app>:snippet`.
-- Because follow-ups use `scope = 'plugin_state_snippet'` and `initial = false`,
-- they never re-trigger themselves or worker prewarms.

ALTER TABLE public.updates_cache_purge_pending
  DROP CONSTRAINT IF EXISTS updates_cache_purge_pending_scope_check;

ALTER TABLE public.updates_cache_purge_pending
  ADD CONSTRAINT updates_cache_purge_pending_scope_check
  CHECK (scope = ANY (ARRAY['app'::text, 'versions'::text, 'plugin_state'::text, 'plugin_state_snippet'::text, 'files'::text]));

CREATE OR REPLACE FUNCTION public.ack_updates_cache_purge(
  p_lease_token uuid,
  p_success boolean,
  p_retry_after_seconds integer DEFAULT 5
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO ''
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
    FROM (SELECT DISTINCT app_id, scope FROM done WHERE initial AND scope <> 'plugin_state') AS pairs
    CROSS JOIN (VALUES
      (interval '3 seconds'), (interval '10 seconds'), (interval '60 seconds'), (interval '180 seconds')
    ) AS delays (delay)
    UNION ALL
    SELECT pairs.app_id, 'plugin_state_snippet', v_now + delays.delay, false
    FROM (SELECT DISTINCT app_id FROM done WHERE scope = 'plugin_state') AS pairs
    CROSS JOIN (VALUES
      (interval '3 seconds'), (interval '10 seconds'), (interval '30 seconds')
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
