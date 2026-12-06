-- terminal_session_reserve: a reused reservation also returns the apikey_id it was made
-- with. The cloud terminal binds a session to the API key that created it; when the
-- creating request is lost after the reservation commits, only a retry with that same key
-- may still become the session's creator. Returning it from the reservation itself avoids
-- a separate read that could see an older snapshot. Body otherwise unchanged from
-- 20261203224020_terminal_sessions.sql.

CREATE OR REPLACE FUNCTION public.terminal_session_reserve(
  p_session_key text,
  p_org_id uuid,
  p_app_id text,
  p_apikey_id bigint,
  p_max_duration_minutes integer DEFAULT 120,
  p_max_concurrency integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
-- p_max_duration_minutes and p_max_concurrency are the worker's ceilings; the org's plan
-- (terminal_org_limits) sets the actual values for a new session, and every ok response
-- carries the session's max_duration_minutes so the worker arms its alarm from it.
-- A reused reservation also returns the apikey_id it was made with, read in this same
-- statement, so the terminal can let only that key take over a session whose first arm
-- was lost.
DECLARE
  v_active integer;
  v_started_at timestamptz;
  v_max_minutes integer;
  v_now timestamptz;
  v_limits jsonb;
  v_concurrency integer;
  v_apikey_id bigint;
BEGIN
  IF p_session_key IS NULL OR length(trim(p_session_key)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session_key');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.apps a WHERE a.app_id = p_app_id AND a.owner_org = p_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_app');
  END IF;

  SELECT t.started_at, t.max_duration_minutes, t.apikey_id
  INTO v_started_at, v_max_minutes, v_apikey_id
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key
    AND t.status = 'active'
    AND t.started_at + make_interval(mins => t.max_duration_minutes) > clock_timestamp();
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'session_key', p_session_key, 'reused', true, 'created', false,
      'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint,
      'max_duration_minutes', v_max_minutes,
      'apikey_id', v_apikey_id
    );
  END IF;

  -- Credit settlement may later update the org row. Serialize terminal accounting independently.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('terminal_session_accounting:' || p_org_id::text, 0));

  -- One time for the reuse check, the quota and the new row, read after the lock
  -- wait, so a session cannot expire between the checks of one reservation.
  v_now := clock_timestamp();

  SELECT t.started_at, t.max_duration_minutes, t.apikey_id
  INTO v_started_at, v_max_minutes, v_apikey_id
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key
    AND t.status = 'active'
    AND t.started_at + make_interval(mins => t.max_duration_minutes) > v_now;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'session_key', p_session_key, 'reused', true, 'created', false,
      'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint,
      'max_duration_minutes', v_max_minutes,
      'apikey_id', v_apikey_id
    );
  END IF;

  -- A key that exists but is not reusable is over for good; report that
  -- before the quota so a client never retries an ended session.
  IF EXISTS (
    SELECT 1 FROM public.terminal_sessions t WHERE t.session_key = p_session_key
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_ended');
  END IF;

  -- The plan decides only new sessions, read under the org lock: a running session keeps
  -- its limits, and a session that ended while this call waited counts in the usage.
  v_limits := public.terminal_org_limits(p_org_id, v_now);
  IF NOT (v_limits->>'ok')::boolean THEN
    RETURN v_limits;
  END IF;
  v_concurrency := LEAST(p_max_concurrency, (v_limits->>'concurrency')::integer);
  v_max_minutes := LEAST(p_max_duration_minutes, (v_limits->>'max_session_minutes')::integer);

  SELECT public.terminal_count_active_sessions(p_org_id, v_now) INTO v_active;
  IF v_active >= v_concurrency THEN
    RETURN jsonb_build_object('ok', false, 'error', 'concurrency_limit', 'active', v_active, 'limit', v_concurrency);
  END IF;

  INSERT INTO public.terminal_sessions (
    session_key, owner_org, app_id, apikey_id, status, max_duration_minutes, started_at, reserved_included_seconds
  )
  VALUES (
    p_session_key, p_org_id, p_app_id, p_apikey_id, 'active', v_max_minutes, v_now, (v_limits->>'included_seconds')::bigint
  )
  RETURNING started_at INTO v_started_at;

  RETURN jsonb_build_object(
    'ok', true, 'session_key', p_session_key, 'created', true, 'reused', false,
    'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint,
    'max_duration_minutes', v_max_minutes
  );
END;
$$;

ALTER FUNCTION public.terminal_session_reserve(text, uuid, text, bigint, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_session_reserve(text, uuid, text, bigint, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_session_reserve(text, uuid, text, bigint, integer, integer) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_session_reserve(text, uuid, text, bigint, integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_session_reserve(text, uuid, text, bigint, integer, integer) TO service_role;
