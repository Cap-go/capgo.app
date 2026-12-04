-- Cloud terminal sessions (metered, service-managed). One row per org:app:session key.
--
-- Access and limits come from the org's plan, like native build minutes:
--   plans.terminal_time_unit            included seconds per billing cycle
--   plans.terminal_concurrency          sessions running at once
--   plans.terminal_max_session_minutes  longest session
-- A running trial gets at most 60 minutes, 1 session and 30 minute sessions.
-- An org with usage credits and no plan (credit-only) gets 1 session of up to
-- 30 minutes and pays every minute from credits. Minutes past the included
-- amount are charged from usage credits (credit_metric_type 'terminal_time');
-- with no credits left, new sessions are refused until the next cycle.

ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS terminal_time_unit bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS terminal_concurrency integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS terminal_max_session_minutes integer NOT NULL DEFAULT 60;

ALTER TABLE public.plans
  ADD CONSTRAINT plans_terminal_concurrency_positive CHECK (terminal_concurrency > 0),
  ADD CONSTRAINT plans_terminal_max_session_minutes_range CHECK (terminal_max_session_minutes BETWEEN 1 AND 120),
  ADD CONSTRAINT plans_terminal_time_unit_nonnegative CHECK (terminal_time_unit >= 0);

COMMENT ON COLUMN public.plans.terminal_time_unit IS 'Cloud terminal seconds included per billing cycle; usage past it is charged from usage credits.';
COMMENT ON COLUMN public.plans.terminal_concurrency IS 'Cloud terminal sessions an org on this plan can run at once.';
COMMENT ON COLUMN public.plans.terminal_max_session_minutes IS 'Longest cloud terminal session on this plan, in minutes.';

UPDATE public.plans SET terminal_time_unit = 300 * 60, terminal_concurrency = 1, terminal_max_session_minutes = 60 WHERE name = 'Solo';
UPDATE public.plans SET terminal_time_unit = 1000 * 60, terminal_concurrency = 2, terminal_max_session_minutes = 60 WHERE name = 'Maker';
UPDATE public.plans SET terminal_time_unit = 5000 * 60, terminal_concurrency = 5, terminal_max_session_minutes = 120 WHERE name = 'Team';
UPDATE public.plans SET terminal_time_unit = 20000 * 60, terminal_concurrency = 10, terminal_max_session_minutes = 120 WHERE name = 'Enterprise';

ALTER TABLE public.stripe_info
  ADD COLUMN IF NOT EXISTS terminal_time_exceeded boolean DEFAULT false;

COMMENT ON COLUMN public.stripe_info.terminal_time_exceeded IS
  'Cloud terminal minutes are past the plan and usage credits did not cover them. Blocks new terminal sessions only; it does not affect is_good_plan.';

-- $0.01 per terminal minute past the plan (unit: seconds, priced per 60).
INSERT INTO public.capgo_credits_steps (type, step_min, step_max, price_per_unit, unit_factor, org_id)
SELECT 'terminal_time', 0, 9223372036854775807, 0.01, 60, NULL
WHERE NOT EXISTS (
  SELECT 1 FROM public.capgo_credits_steps WHERE type = 'terminal_time' AND org_id IS NULL
);

CREATE TABLE public.terminal_sessions (
  session_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  owner_org uuid NOT NULL REFERENCES public.orgs (id) ON DELETE CASCADE,
  -- No foreign key to apps: deleting an app must not delete the minutes its sessions
  -- billed in the current cycle (the org still pays for them).
  app_id text NOT NULL,
  apikey_id bigint REFERENCES public.apikeys (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sleeping', 'ended', 'teardown')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- When the finish recorded billed_minutes. Usage is counted by billed_at, not ended_at:
  -- a finish retried after a cycle rollover bills to the teardown time (ended_at) but its
  -- minutes count in the open cycle, whose overage is still applied.
  billed_at timestamptz,
  reserved_included_seconds bigint CHECK (reserved_included_seconds >= 0),
  billed_minutes integer NOT NULL DEFAULT 0 CHECK (billed_minutes >= 0),
  max_duration_minutes integer NOT NULL DEFAULT 60 CHECK (max_duration_minutes BETWEEN 1 AND 120),
  teardown_reason text,
  ws_connect_token_hash text,
  ws_connect_token_expires_at timestamptz
);

ALTER TABLE public.terminal_sessions OWNER TO postgres;

COMMENT ON TABLE public.terminal_sessions IS
  'Metered cloud terminal sandboxes. Active rows count against the plan''s concurrency; billed_minutes of ended rows are the org''s terminal_time usage.';

-- (owner_org, started_at) lets the concurrency count read only the last
-- 120 minutes (the longest session on any plan) of active rows, even when
-- finishes were missed.
CREATE INDEX terminal_sessions_owner_active_idx
  ON public.terminal_sessions (owner_org, started_at)
  WHERE status = 'active';

-- Terminal usage of a billing cycle: ended rows by org and billing time.
CREATE INDEX terminal_sessions_owner_billed_idx
  ON public.terminal_sessions (owner_org, billed_at)
  WHERE status = 'ended';

-- The stats cron finds orgs with recent terminal usage across all orgs.
CREATE INDEX terminal_sessions_billed_idx
  ON public.terminal_sessions (billed_at)
  WHERE status = 'ended';

-- ON DELETE SET NULL from apikeys (bulk expired-key cleanup) looks sessions up by key.
CREATE INDEX terminal_sessions_apikey_idx
  ON public.terminal_sessions (apikey_id)
  WHERE apikey_id IS NOT NULL;

CREATE INDEX terminal_sessions_app_active_idx
  ON public.terminal_sessions (app_id)
  WHERE status = 'active';

ALTER TABLE public.terminal_sessions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Deny all direct access on terminal_sessions"
  ON public.terminal_sessions
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON TABLE public.terminal_sessions FROM PUBLIC;
REVOKE ALL ON TABLE public.terminal_sessions FROM anon;
REVOKE ALL ON TABLE public.terminal_sessions FROM authenticated;
GRANT ALL ON TABLE public.terminal_sessions TO service_role;

-- Terminal seconds an org used in [p_start, p_end): billed minutes of ended sessions,
-- by end time. Sessions still running are billed when they end.
CREATE OR REPLACE FUNCTION public.get_org_terminal_time_unit(
  p_org_id uuid,
  p_start_date timestamptz,
  p_end_date timestamptz
)
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_internal_request_role(public.current_request_role())
    AND NOT public.rbac_check_permission_request(
      public.rbac_perm_org_read_billing(),
      p_org_id,
      NULL::character varying,
      NULL::bigint
    )
  THEN
    RETURN NULL;
  END IF;

  RETURN (
    SELECT COALESCE(SUM(t.billed_minutes), 0)::bigint * 60
    FROM public.terminal_sessions t
    WHERE t.owner_org = p_org_id
      AND t.status = 'ended'
      AND t.billed_at >= p_start_date
      AND t.billed_at < p_end_date
  );
END;
$$;

ALTER FUNCTION public.get_org_terminal_time_unit(uuid, timestamptz, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_org_terminal_time_unit(uuid, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_org_terminal_time_unit(uuid, timestamptz, timestamptz) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_org_terminal_time_unit(uuid, timestamptz, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_org_terminal_time_unit(uuid, timestamptz, timestamptz) TO service_role;

COMMENT ON FUNCTION public.get_org_terminal_time_unit(uuid, timestamptz, timestamptz) IS
  'Cloud terminal seconds billed to an org between two times (ended sessions, by billed_at). Needs org billing read, or an internal role.';

-- What the org's plan allows right now. Returns
--   {"ok": true, "concurrency": n, "max_session_minutes": n, "included_seconds": n,
--    "used_seconds": n, "has_credits": bool}
-- or {"ok": false, "error": "terminal_not_entitled" | "terminal_time_exceeded"}.
-- Service-only: callers are the terminal worker's write transactions.
CREATE OR REPLACE FUNCTION public.terminal_org_limits(p_org_id uuid, p_now timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_has_credits boolean;
  v_trial_running boolean := false;
  v_paying boolean := false;
  v_plan public.plans%ROWTYPE;
  v_has_plan boolean := false;
  v_concurrency integer;
  v_max_minutes integer;
  v_included bigint;
  v_used bigint;
  v_cycle_start timestamptz;
  v_cycle_end timestamptz;
  -- The reservation passes the time it sampled after the org lock: now() is the transaction
  -- start, which can be in the previous cycle or trial day after a lock wait.
  v_now timestamptz := COALESCE(p_now, clock_timestamp());
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.usage_credit_balances ucb
    WHERE ucb.org_id = p_org_id
      AND COALESCE(ucb.available_credits, 0) > 0
  ) INTO v_has_credits;

  -- Trial running by calendar date, the same cutoff as every other plan gate.
  SELECT
    COALESCE((si.trial_at AT TIME ZONE 'UTC')::date - (v_now AT TIME ZONE 'UTC')::date > 0, false),
    COALESCE(si.status = 'succeeded' AND (si.subscription_anchor_end IS NULL OR si.subscription_anchor_end > v_now), false)
  INTO v_trial_running, v_paying
  FROM public.orgs o
  JOIN public.stripe_info si ON si.customer_id = o.customer_id
  WHERE o.id = p_org_id
  LIMIT 1;

  IF NOT (COALESCE(v_paying, false) OR COALESCE(v_trial_running, false) OR v_has_credits) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'terminal_not_entitled');
  END IF;

  SELECT p.*
  INTO v_plan
  FROM public.orgs o
  JOIN public.stripe_info si ON si.customer_id = o.customer_id
  JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
  WHERE o.id = p_org_id
  LIMIT 1;
  v_has_plan := FOUND;

  IF v_paying AND v_has_plan THEN
    v_concurrency := v_plan.terminal_concurrency;
    v_max_minutes := v_plan.terminal_max_session_minutes;
    v_included := v_plan.terminal_time_unit;
  ELSIF v_trial_running AND v_has_plan THEN
    v_concurrency := LEAST(v_plan.terminal_concurrency, 1);
    v_max_minutes := LEAST(v_plan.terminal_max_session_minutes, 30);
    v_included := LEAST(v_plan.terminal_time_unit, 60 * 60);
  ELSE
    -- Credit-only org: every minute is paid from credits.
    v_concurrency := 1;
    v_max_minutes := 30;
    v_included := 0;
  END IF;

  -- get_org_billing_cycle at v_now instead of the transaction start.
  SELECT cycle.cycle_start, cycle.cycle_end
  INTO v_cycle_start, v_cycle_end
  FROM (SELECT 1) AS single_row
  LEFT JOIN public.orgs o ON o.id = p_org_id
  LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
  CROSS JOIN LATERAL public.billing_cycle_for_anchor(
    si.subscription_anchor_start,
    si.subscription_anchor_end,
    v_now
  ) AS cycle
  LIMIT 1;

  SELECT COALESCE(SUM(t.billed_minutes), 0)::bigint * 60
  INTO v_used
  FROM public.terminal_sessions t
  WHERE t.owner_org = p_org_id
    AND t.status = 'ended'
    AND t.billed_at >= v_cycle_start
    AND t.billed_at < v_cycle_end;

  SELECT v_used + COALESCE(SUM(t.max_duration_minutes), 0)::bigint * 60
  INTO v_used
  FROM public.terminal_sessions t
  WHERE t.owner_org = p_org_id AND t.status = 'active'
    -- Teardown retries for two minutes and then hourly for seven days after expiry.
    AND t.started_at >= v_now - interval '7 days 122 minutes'
    AND t.started_at + t.max_duration_minutes * interval '1 minute'
      BETWEEN v_now - interval '7 days 2 minutes' AND v_now;

  -- Past the included minutes, credits pay; without credits, no new session. This reads
  -- the usage itself instead of stripe_info.terminal_time_exceeded, which the stats cron
  -- sets later and clears only after the cycle rolls over.
  IF NOT v_has_credits AND v_used >= v_included THEN
    RETURN jsonb_build_object(
      'ok', false, 'error', 'terminal_time_exceeded',
      'included_seconds', v_included, 'used_seconds', v_used
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'concurrency', v_concurrency,
    'max_session_minutes', v_max_minutes,
    'included_seconds', v_included,
    'used_seconds', v_used,
    'has_credits', v_has_credits
  );
END;
$$;

ALTER FUNCTION public.terminal_org_limits(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_org_limits(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_org_limits(uuid, timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_org_limits(uuid, timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_org_limits(uuid, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.terminal_count_active_sessions(p_org_id uuid, p_now timestamptz)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- p_now is sampled once by the caller after it holds the org lock (the transaction
  -- start time can be stale after a lock wait). As a parameter it is a plain value, so
  -- the lower bound is an index condition on (owner_org, started_at); max_duration_minutes
  -- is at most 120 (table CHECK), so older rows can never be active.
  SELECT COUNT(*)::integer
  FROM public.terminal_sessions
  WHERE owner_org = p_org_id
    AND status = 'active'
    AND started_at > p_now - interval '120 minutes'
    AND started_at + make_interval(mins => max_duration_minutes) > p_now;
$$;

ALTER FUNCTION public.terminal_count_active_sessions(uuid, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_count_active_sessions(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_count_active_sessions(uuid, timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_count_active_sessions(uuid, timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_count_active_sessions(uuid, timestamptz) TO service_role;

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
DECLARE
  v_active integer;
  v_started_at timestamptz;
  v_max_minutes integer;
  v_now timestamptz;
  v_limits jsonb;
  v_concurrency integer;
BEGIN
  IF p_session_key IS NULL OR length(trim(p_session_key)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session_key');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.apps a WHERE a.app_id = p_app_id AND a.owner_org = p_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_app');
  END IF;

  SELECT t.started_at, t.max_duration_minutes
  INTO v_started_at, v_max_minutes
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key
    AND t.status = 'active'
    AND t.started_at + make_interval(mins => t.max_duration_minutes) > clock_timestamp();
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'session_key', p_session_key, 'reused', true, 'created', false,
      'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint,
      'max_duration_minutes', v_max_minutes
    );
  END IF;

  -- Credit settlement may later update the org row. Serialize terminal accounting independently.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('terminal_session_accounting:' || p_org_id::text, 0));

  -- One time for the reuse check, the quota and the new row, read after the lock
  -- wait, so a session cannot expire between the checks of one reservation.
  v_now := clock_timestamp();

  SELECT t.started_at, t.max_duration_minutes
  INTO v_started_at, v_max_minutes
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key
    AND t.status = 'active'
    AND t.started_at + make_interval(mins => t.max_duration_minutes) > v_now;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'session_key', p_session_key, 'reused', true, 'created', false,
      'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint,
      'max_duration_minutes', v_max_minutes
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

CREATE OR REPLACE FUNCTION public.terminal_session_finish(
  p_session_key text,
  p_reason text DEFAULT 'normal',
  p_ended_at timestamptz DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
-- Returns the billed minutes; 0 when the session already ended; NULL when no session
-- exists for the key, so the caller can tell an unknown key from an ended session.
DECLARE
  v_row public.terminal_sessions%ROWTYPE;
  v_owner_org uuid;
  v_cycle_start timestamptz;
  v_cycle_end timestamptz;
  v_included bigint;
  v_used bigint;
  v_minutes integer;
  v_ended_at timestamptz;
  v_now timestamptz;
BEGIN
  SELECT t.owner_org
  INTO v_owner_org
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- The per-org session-accounting lock shared with terminal_session_reserve, taken before the session row: a reservation
  -- reads usage and the active count under it, so a finish cannot commit between the two
  -- reads (the session would be in neither).
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('terminal_session_accounting:' || v_owner_org::text, 0));

  SELECT *
  INTO v_row
  FROM public.terminal_sessions
  WHERE session_key = p_session_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  IF v_row.status <> 'active' THEN
    RETURN 0;
  END IF;

  v_now := clock_timestamp();
  -- p_ended_at is the original teardown time, so a finish retried after a DB
  -- outage bills up to the teardown, not up to the retry. It is clamped to
  -- [started_at, v_now]; NULL means v_now.
  v_ended_at := LEAST(v_now, GREATEST(v_row.started_at, coalesce(p_ended_at, v_now)));

  IF p_reason = 'ws_token_failed' THEN
    v_minutes := 0;
  ELSE
    -- Billing policy: whole elapsed minutes, rounded down, with a 1 minute
    -- minimum and capped at max_duration_minutes. Partial minutes beyond the
    -- first are intentionally not billed.
    v_minutes := LEAST(
      v_row.max_duration_minutes,
      GREATEST(1, floor(extract(epoch FROM (v_ended_at - v_row.started_at)) / 60)::integer)
    );
  END IF;

  UPDATE public.terminal_sessions
  SET status = 'ended',
      ended_at = v_ended_at,
      billed_at = v_now,
      updated_at = v_now,
      billed_minutes = v_minutes,
      teardown_reason = left(coalesce(p_reason, 'normal'), 120)
  WHERE session_key = p_session_key;

  -- Settle against the cycle containing billed_at in the same commit as the finish.
  -- The credit ledger reconciles cumulative cycle usage, including later cron replays.
  IF v_minutes > 0 THEN
    SELECT cycle.cycle_start, cycle.cycle_end,
      CASE
        WHEN p.id IS NOT NULL AND si.status = 'succeeded' AND (si.subscription_anchor_end IS NULL OR si.subscription_anchor_end > v_now)
          THEN p.terminal_time_unit
        WHEN p.id IS NOT NULL AND (si.trial_at AT TIME ZONE 'UTC')::date > (v_now AT TIME ZONE 'UTC')::date
          THEN LEAST(p.terminal_time_unit, 3600)
        WHEN EXISTS (SELECT 1 FROM public.usage_credit_balances b WHERE b.org_id = o.id AND b.available_credits > 0) THEN 0
        ELSE COALESCE(v_row.reserved_included_seconds, p.terminal_time_unit)
      END
    INTO v_cycle_start, v_cycle_end, v_included
    FROM public.orgs o
    LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
    LEFT JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
    CROSS JOIN LATERAL public.billing_cycle_for_anchor(si.subscription_anchor_start, si.subscription_anchor_end, v_now) cycle
    WHERE o.id = v_owner_org
    LIMIT 1;

    IF v_included IS NOT NULL THEN
      SELECT COALESCE(SUM(t.billed_minutes), 0)::bigint * 60 INTO v_used
      FROM public.terminal_sessions t
      WHERE t.owner_org = v_owner_org AND t.status = 'ended'
        AND t.billed_at >= v_cycle_start AND t.billed_at < v_cycle_end;
      IF v_used > v_included THEN
        PERFORM public.apply_usage_overage(v_owner_org, 'terminal_time', v_used - v_included,
          v_cycle_start, v_cycle_end, NULL, v_included);
      END IF;
    END IF;
  END IF;

  RETURN v_minutes;
END;
$$;

ALTER FUNCTION public.terminal_session_finish(text, text, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_session_finish(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_session_finish(text, text, timestamptz) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_session_finish(text, text, timestamptz) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_session_finish(text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.terminal_session_set_ws_token(
  p_session_key text,
  p_token_hash text,
  p_ttl_seconds integer DEFAULT 300
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.terminal_sessions%ROWTYPE;
  v_now timestamptz;
BEGIN
  SELECT *
  INTO v_row
  FROM public.terminal_sessions
  WHERE session_key = p_session_key
  FOR UPDATE;

  -- Read the clock after the row lock: now() is the transaction start and can be
  -- before an expiry that happened while this call waited.
  v_now := clock_timestamp();
  IF NOT FOUND
    OR v_row.status <> 'active'
    OR v_row.started_at + make_interval(mins => v_row.max_duration_minutes) <= v_now
  THEN
    RETURN false;
  END IF;

  UPDATE public.terminal_sessions
  SET ws_connect_token_hash = p_token_hash,
      ws_connect_token_expires_at = v_now + make_interval(secs => p_ttl_seconds),
      updated_at = v_now
  WHERE session_key = p_session_key;
  RETURN true;
END;
$$;

ALTER FUNCTION public.terminal_session_set_ws_token(text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_session_set_ws_token(text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_session_set_ws_token(text, text, integer) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_session_set_ws_token(text, text, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_session_set_ws_token(text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.terminal_session_consume_ws_token(
  p_session_key text,
  p_token_hash text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
-- Consumes the single-use connect token and returns the session started_at in epoch ms,
-- or NULL when the token is wrong, expired or the session is not live. The upgrade uses
-- this write result instead of a separate (cacheable) status read.
DECLARE
  v_row public.terminal_sessions%ROWTYPE;
  v_now timestamptz;
BEGIN
  SELECT *
  INTO v_row
  FROM public.terminal_sessions
  WHERE session_key = p_session_key
  FOR UPDATE;

  -- Read the clock after the row lock: now() is the transaction start and can be
  -- before a token or session expiry that happened while this call waited.
  v_now := clock_timestamp();
  IF NOT FOUND
    OR v_row.status <> 'active'
    OR v_row.ws_connect_token_hash IS DISTINCT FROM p_token_hash
    OR v_row.ws_connect_token_expires_at IS NULL
    OR v_row.ws_connect_token_expires_at <= v_now
    OR v_row.started_at + make_interval(mins => v_row.max_duration_minutes) <= v_now
  THEN
    RETURN NULL;
  END IF;

  -- Under the row lock: a valid token is consumed exactly once.
  UPDATE public.terminal_sessions
  SET ws_connect_token_hash = NULL,
      ws_connect_token_expires_at = NULL,
      updated_at = v_now
  WHERE session_key = p_session_key;
  RETURN floor(extract(epoch FROM v_row.started_at) * 1000)::bigint;
END;
$$;

ALTER FUNCTION public.terminal_session_consume_ws_token(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_session_consume_ws_token(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_session_consume_ws_token(text, text) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_session_consume_ws_token(text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_session_consume_ws_token(text, text) TO service_role;

-- process_cron_stats_jobs from 20261129152638_stats_refresh_build_only_apps.sql,
-- unchanged except for the terminal_sessions source of active apps.
CREATE OR REPLACE FUNCTION public.process_cron_stats_jobs()
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  -- stat_app_queue drains up to 30/min; release 25/min to keep headroom.
  v_per_minute CONSTANT integer := 25;
  v_now_utc timestamp without time zone := pg_catalog.timezone('UTC', pg_catalog.clock_timestamp());
  v_refresh_ttl CONSTANT interval := INTERVAL '5 minutes';
  v_app_ids character varying[];
  v_org_ids uuid[];
  v_queue_app_ids character varying[];
  v_queue_org_ids uuid[];
  v_slot record;
  v_terminal_org record;
BEGIN
  WITH active_apps AS (
    SELECT DISTINCT av.app_id
    FROM public.app_versions av
    WHERE av.created_at >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    SELECT DISTINCT dm.app_id
    FROM public.daily_mau dm
    WHERE dm.date >= pg_catalog.now() - INTERVAL '30 days' AND dm.mau > 0

    UNION

    SELECT DISTINCT du.app_id
    FROM public.device_usage du
    WHERE du.timestamp >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    SELECT DISTINCT bu.app_id
    FROM public.bandwidth_usage bu
    WHERE bu.timestamp >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    -- Native builds are billable usage too: apps that only build (no bundle,
    -- no devices) must still refresh their org's plan status.
    SELECT DISTINCT bt.app_id
    FROM public.daily_build_time bt
    WHERE bt.date >= (pg_catalog.now() - INTERVAL '30 days')::date

    UNION

    -- Cloud terminal minutes are billable usage: an app used only through the
    -- terminal must still refresh its org's plan status and terminal overage.
    -- Only while the app still belongs to the org the minutes are billed to;
    -- otherwise the org is refreshed directly below.
    SELECT DISTINCT ts.app_id
    FROM public.terminal_sessions ts
    INNER JOIN public.apps terminal_app
      ON terminal_app.app_id = ts.app_id
      AND terminal_app.owner_org = ts.owner_org
    WHERE ts.status = 'ended'
      AND ts.billed_at >= pg_catalog.now() - INTERVAL '30 days'

    UNION

    SELECT a.app_id
    FROM public.apps a
    INNER JOIN public.orgs o ON o.id = a.owner_org
    LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
    LEFT JOIN public.app_stats_refresh_state s ON s.app_id = a.app_id
    WHERE (si.status = 'succeeded' OR o.has_usage_credits)
      AND (s.stats_updated_at IS NULL
        OR s.stats_updated_at < pg_catalog.timezone('UTC', pg_catalog.now()) - INTERVAL '20 hours')
      AND (
        -- The usage cycle rolled over since the plan was last calculated:
        -- refresh once so an idle org does not keep last cycle's overage flags.
        -- Use the computed monthly cycle (yearly plans and credit-only orgs
        -- roll monthly), not the raw Stripe anchor.
        EXISTS (
          SELECT 1
          FROM public.org_stats_refresh_state org_state
          CROSS JOIN LATERAL public.billing_cycle_for_anchor(
            si.subscription_anchor_start,
            si.subscription_anchor_end,
            pg_catalog.now()
          ) AS cycle
          WHERE org_state.org_id = a.owner_org
            AND org_state.plan_calculated_at < cycle.cycle_start
        )
        OR EXISTS (
          SELECT 1
          FROM public.app_versions stored
          WHERE stored.app_id = a.app_id
            AND stored.deleted = false
        )
        OR EXISTS (
          -- An event written after how far the latest storage refresh
          -- calculated (it read version_meta up to there), not after
          -- stats_updated_at (its completion): a removal while a refresh ran,
          -- or one recorded late and dated at the deletion (before that
          -- cutoff), still gets refreshed. recorded_at is set at insert, not
          -- commit: an event recorded up to 1 hour before the cutoff may not
          -- have been visible to that refresh (these writes run in short,
          -- statement-timeout-bound transactions), so it is refreshed once
          -- more.
          SELECT 1
          FROM public.version_meta event
          WHERE event.app_id = a.app_id
            AND event.recorded_at > COALESCE(
              (
                SELECT pg_catalog.timezone('UTC', max(refresh.calculated_until)) - interval '1 hour'
                FROM public.daily_storage_hourly_refreshes refresh
                WHERE refresh.app_id = a.app_id
                  AND refresh.owner_org = a.owner_org
              ),
              '-infinity'::timestamp
            )
        )
      )
  )
  SELECT
    pg_catalog.array_agg(a.app_id ORDER BY a.app_id),
    pg_catalog.array_agg(a.owner_org ORDER BY a.app_id)
  INTO v_app_ids, v_org_ids
  FROM active_apps
  INNER JOIN public.apps a ON a.app_id = active_apps.app_id;

  -- Terminal minutes of an app that was deleted or moved to another org stay billed to the
  -- session's org (terminal_sessions.owner_org), which the app jobs above no longer reach:
  -- refresh that org's plan status and terminal overage with an org job.
  FOR v_terminal_org IN
    SELECT DISTINCT ts.owner_org, o.customer_id
    FROM public.terminal_sessions ts
    INNER JOIN public.orgs o ON o.id = ts.owner_org
    LEFT JOIN public.org_stats_refresh_state org_state ON org_state.org_id = ts.owner_org
    WHERE ts.status = 'ended'
      AND ts.billed_at >= pg_catalog.now() - INTERVAL '30 days'
      AND NOT EXISTS (
        SELECT 1 FROM public.apps a
        WHERE a.app_id = ts.app_id
          AND a.owner_org = ts.owner_org
      )
      AND (org_state.stats_updated_at IS NULL OR org_state.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (org_state.stats_refresh_requested_at IS NULL OR org_state.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
  LOOP
    PERFORM public.queue_cron_stat_org_for_org(v_terminal_org.owner_org, v_terminal_org.customer_id);
  END LOOP;

  IF v_app_ids IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.org_stats_refresh_state (org_id)
  SELECT DISTINCT org_ids.org_id
  FROM pg_catalog.unnest(v_org_ids) AS org_ids(org_id)
  ON CONFLICT ON CONSTRAINT org_stats_refresh_state_pkey DO NOTHING;

  PERFORM 1
  FROM public.org_stats_refresh_state s
  WHERE s.org_id = ANY(v_org_ids)
  ORDER BY s.org_id
  FOR UPDATE;

  WITH requested AS (
    INSERT INTO public.app_stats_refresh_state (app_id, owner_org, stats_refresh_requested_at)
    SELECT candidate.app_id, candidate.owner_org, v_now_utc
    FROM ROWS FROM (pg_catalog.unnest(v_app_ids), pg_catalog.unnest(v_org_ids)) AS candidate(app_id, owner_org)
    LEFT JOIN public.app_stats_refresh_state s ON s.app_id = candidate.app_id
    WHERE (s.stats_updated_at IS NULL OR s.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (s.stats_refresh_requested_at IS NULL OR s.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
    ON CONFLICT (app_id) DO UPDATE
    SET owner_org = EXCLUDED.owner_org,
        stats_refresh_requested_at = EXCLUDED.stats_refresh_requested_at
    WHERE (app_stats_refresh_state.stats_updated_at IS NULL
        OR app_stats_refresh_state.stats_updated_at < v_now_utc - v_refresh_ttl)
      AND (app_stats_refresh_state.stats_refresh_requested_at IS NULL
        OR app_stats_refresh_state.stats_refresh_requested_at < v_now_utc - v_refresh_ttl)
    RETURNING app_id, owner_org
  )
  SELECT
    pg_catalog.array_agg(requested.app_id ORDER BY requested.app_id),
    pg_catalog.array_agg(requested.owner_org ORDER BY requested.app_id)
  INTO v_queue_app_ids, v_queue_org_ids
  FROM requested
  WHERE NOT EXISTS (
    SELECT 1 FROM pgmq.q_cron_stat_app queued_job
    WHERE queued_job.message->'payload'->>'appId' = requested.app_id
  );

  IF v_queue_app_ids IS NULL THEN
    RETURN;
  END IF;

  FOR v_slot IN
    SELECT
      ((queued.position - 1) / v_per_minute)::integer AS slot,
      pg_catalog.array_agg(pg_catalog.jsonb_build_object(
        'function_name', 'cron_stat_app',
        'function_type', 'cloudflare',
        'payload', pg_catalog.jsonb_build_object(
          'appId', queued.app_id,
          'orgId', queued.owner_org,
          'todayOnly', false
        )
      ) ORDER BY queued.position) AS messages
    FROM ROWS FROM (pg_catalog.unnest(v_queue_app_ids), pg_catalog.unnest(v_queue_org_ids)) WITH ORDINALITY AS queued(app_id, owner_org, position)
    GROUP BY 1
    ORDER BY 1
  LOOP
    PERFORM pgmq.send_batch('cron_stat_app', v_slot.messages, v_slot.slot * 60);
  END LOOP;
END;
$$;
