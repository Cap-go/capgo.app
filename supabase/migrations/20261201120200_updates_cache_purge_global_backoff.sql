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

-- Same as 20261008123150_fix_claim_updates_cache_purge_plpgsql_check, except
-- that a claim never moves last_claim_at backwards, so it cannot overwrite a
-- back-off set by a failed ack that committed while the claim was running.
CREATE OR REPLACE FUNCTION public.claim_updates_cache_purge(p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_last timestamptz;
  v_min_interval constant interval := INTERVAL '1 second';
  v_lease interval := INTERVAL '2 minutes';
  v_token uuid := gen_random_uuid();
  v_apps jsonb;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('updates_cache_purge_claim')) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'busy');
  END IF;

  SELECT last_claim_at INTO v_last FROM public.updates_cache_purge_state WHERE id;
  IF v_last > v_now - v_min_interval THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'throttled',
      'wait_ms', CEIL(EXTRACT(EPOCH FROM (v_last + v_min_interval - v_now)) * 1000)::int
    );
  END IF;

  WITH picked AS (
    SELECT p.app_id, p.scope
    FROM public.updates_cache_purge_pending p
    WHERE p.due_at <= v_now AND (p.lease_token IS NULL OR p.leased_until <= v_now)
    GROUP BY p.app_id, p.scope
    ORDER BY MIN(p.due_at)
    LIMIT GREATEST(LEAST(p_limit, 1000), 1)
  ),
  claimed AS (
    UPDATE public.updates_cache_purge_pending p
    SET lease_token = v_token, leased_until = v_now + v_lease
    FROM picked
    WHERE p.app_id = picked.app_id
      AND p.scope = picked.scope
      AND p.due_at <= v_now
      AND (p.lease_token IS NULL OR p.leased_until <= v_now)
    RETURNING p.app_id, p.scope, p.initial
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('app_id', c.app_id, 'scope', c.scope, 'initial', c.initial))
  INTO v_apps
  FROM (SELECT app_id, scope, bool_or(initial) AS initial FROM claimed GROUP BY app_id, scope) AS c;

  IF v_apps IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'empty');
  END IF;

  -- GREATEST keeps a back-off a failed ack committed while this claim ran:
  -- the ack does not take the advisory lock, and this UPDATE waits for its
  -- row lock and then sees the committed future timestamp.
  UPDATE public.updates_cache_purge_state SET last_claim_at = GREATEST(last_claim_at, v_now) WHERE id;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'ok',
    'lease_token', v_token,
    'apps', v_apps,
    'has_more', EXISTS (
      SELECT 1 FROM public.updates_cache_purge_pending
      WHERE due_at <= v_now AND (lease_token IS NULL OR leased_until <= v_now)
    )
  );
END;
$$;

ALTER FUNCTION public.claim_updates_cache_purge(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_updates_cache_purge(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.claim_updates_cache_purge(integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_updates_cache_purge(integer) TO service_role;
