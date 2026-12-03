-- Cloud terminal sessions (metered, service-managed). One row per org:app:session key.
ALTER TABLE public.orgs
  ADD COLUMN IF NOT EXISTS cloud_terminal_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.orgs.cloud_terminal_enabled IS
  'When true and the org has a paid plan, API keys may open cloud terminal sessions for entitled apps. Off by default.';

-- cloud_terminal_enabled is billing-gated; guard ships in the same migration as the column.
CREATE OR REPLACE FUNCTION "public"."guard_org_billing_columns"()
RETURNS "trigger"
LANGUAGE "plpgsql" SECURITY DEFINER
SET "search_path" TO ''
AS $$
DECLARE
  v_request_role text := public.current_request_role();
  v_bootstrap_org_id text := COALESCE(
    pg_catalog.current_setting('capgo.org_creation_bootstrap_org_id', true),
    ''
  );
  v_expected_has_usage_credits boolean;
BEGIN
  IF public.is_internal_request_role(v_request_role) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.customer_id IS NOT NULL THEN
      RAISE EXCEPTION 'PERMISSION_DENIED_ORG_CUSTOMER_ID'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.auto_top_up_enabled IS DISTINCT FROM false
      OR NEW.auto_top_up_threshold IS DISTINCT FROM 10::numeric
      OR NEW.auto_top_up_monthly_limit IS DISTINCT FROM 0::numeric
      OR NEW.auto_top_up_last_attempt_at IS NOT NULL
      OR NEW.has_usage_credits IS DISTINCT FROM false
      OR NEW.cloud_terminal_enabled IS DISTINCT FROM false
    THEN
      RAISE EXCEPTION 'PERMISSION_DENIED_ORG_BILLING_COLUMNS'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id
    AND NOT (
      v_bootstrap_org_id <> ''
      AND v_bootstrap_org_id = NEW.id::text
    )
  THEN
    RAISE EXCEPTION 'PERMISSION_DENIED_ORG_CUSTOMER_ID'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.auto_top_up_enabled IS DISTINCT FROM OLD.auto_top_up_enabled
    OR NEW.auto_top_up_threshold IS DISTINCT FROM OLD.auto_top_up_threshold
    OR NEW.auto_top_up_monthly_limit
    IS DISTINCT FROM OLD.auto_top_up_monthly_limit
    OR NEW.auto_top_up_last_attempt_at
    IS DISTINCT FROM OLD.auto_top_up_last_attempt_at
  THEN
    RAISE EXCEPTION 'PERMISSION_DENIED_ORG_BILLING_COLUMNS'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.cloud_terminal_enabled IS DISTINCT FROM OLD.cloud_terminal_enabled THEN
    RAISE EXCEPTION 'PERMISSION_DENIED_ORG_BILLING_COLUMNS'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.has_usage_credits IS DISTINCT FROM OLD.has_usage_credits THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.usage_credit_grants AS g
      WHERE g.org_id = NEW.id
        AND g.expires_at >= pg_catalog.now()
        AND g.credits_consumed < g.credits_total
    ) INTO v_expected_has_usage_credits;

    IF NEW.has_usage_credits IS DISTINCT FROM v_expected_has_usage_credits THEN
      RAISE EXCEPTION 'PERMISSION_DENIED_ORG_BILLING_COLUMNS'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."guard_org_billing_columns"() OWNER TO "postgres";
REVOKE ALL ON FUNCTION "public"."guard_org_billing_columns"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."guard_org_billing_columns"() TO "service_role";

-- Original COMMENT text from 20261026013013_org_billing_columns_guard_extend.sql
-- is kept verbatim; the terminal sentence is appended.
COMMENT ON FUNCTION "public"."guard_org_billing_columns"() IS
'BEFORE INSERT/UPDATE guard for org billing columns (customer_id, '
'has_usage_credits, auto_top_up_*). User/capgkey roles cannot write them; '
'service_role/postgres bypass via is_internal_request_role. Org-create '
'bootstrap may set pending customer_id while '
'capgo.org_creation_bootstrap_org_id matches the row id. has_usage_credits '
'may only change to the usage_credit_grants-derived value. '
'cloud_terminal_enabled is also guarded: User/capgkey roles cannot write it.';

DROP TRIGGER IF EXISTS "guard_org_billing_columns" ON "public"."orgs";

CREATE TRIGGER "guard_org_billing_columns"
BEFORE UPDATE OF
"customer_id",
"has_usage_credits",
"auto_top_up_enabled",
"auto_top_up_threshold",
"auto_top_up_monthly_limit",
"auto_top_up_last_attempt_at",
"cloud_terminal_enabled"
ON "public"."orgs"
FOR EACH ROW
EXECUTE FUNCTION "public"."guard_org_billing_columns"();

CREATE TABLE public.terminal_sessions (
  session_key text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  owner_org uuid NOT NULL REFERENCES public.orgs (id) ON DELETE CASCADE,
  app_id text NOT NULL REFERENCES public.apps (app_id) ON DELETE CASCADE,
  apikey_id bigint REFERENCES public.apikeys (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sleeping', 'ended', 'teardown')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  billed_minutes integer NOT NULL DEFAULT 0 CHECK (billed_minutes >= 0),
  max_duration_minutes integer NOT NULL DEFAULT 60 CHECK (max_duration_minutes BETWEEN 1 AND 60),
  teardown_reason text,
  ws_connect_token_hash text,
  ws_connect_token_expires_at timestamptz
);

ALTER TABLE public.terminal_sessions OWNER TO postgres;

COMMENT ON TABLE public.terminal_sessions IS
  'Metered cloud terminal sandboxes. Active rows count against per-org concurrency; billing is recorded in billed_minutes only (not invoiced yet).';

-- (owner_org, started_at) lets the concurrency count read only the last
-- 60 minutes of active rows, even when finishes were missed.
CREATE INDEX terminal_sessions_owner_active_idx
  ON public.terminal_sessions (owner_org, started_at)
  WHERE status = 'active';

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

CREATE OR REPLACE FUNCTION public.terminal_org_entitled(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.orgs o
    WHERE o.id = p_org_id
      AND o.cloud_terminal_enabled = true
  )
  AND EXISTS (
    SELECT 1
    FROM public.orgs o
    JOIN public.stripe_info si ON si.customer_id = o.customer_id
    WHERE o.id = p_org_id
      AND si.status = 'succeeded'
      AND si.is_good_plan = true
  );
$$;

ALTER FUNCTION public.terminal_org_entitled(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_org_entitled(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_org_entitled(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_org_entitled(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_org_entitled(uuid) TO service_role;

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
  -- is at most 60 (table CHECK), so older rows can never be active.
  SELECT COUNT(*)::integer
  FROM public.terminal_sessions
  WHERE owner_org = p_org_id
    AND status = 'active'
    AND started_at > p_now - interval '60 minutes'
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
  p_max_duration_minutes integer DEFAULT 60,
  p_max_concurrency integer DEFAULT 2
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active integer;
  v_started_at timestamptz;
  v_now timestamptz;
BEGIN
  IF p_session_key IS NULL OR length(trim(p_session_key)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_session_key');
  END IF;

  IF NOT public.terminal_org_entitled(p_org_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'terminal_not_entitled');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.apps a WHERE a.app_id = p_app_id AND a.owner_org = p_org_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_app');
  END IF;

  SELECT t.started_at
  INTO v_started_at
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key
    AND t.status = 'active'
    AND t.started_at + make_interval(mins => t.max_duration_minutes) > clock_timestamp();
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'session_key', p_session_key, 'reused', true, 'created', false,
      'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint
    );
  END IF;

  PERFORM 1
  FROM public.orgs
  WHERE id = p_org_id
  FOR UPDATE;

  IF NOT public.terminal_org_entitled(p_org_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'terminal_not_entitled');
  END IF;

  -- One time for the reuse check, the quota and the new row, read after the lock
  -- wait, so a session cannot expire between the checks of one reservation.
  v_now := clock_timestamp();

  SELECT t.started_at
  INTO v_started_at
  FROM public.terminal_sessions t
  WHERE t.session_key = p_session_key
    AND t.status = 'active'
    AND t.started_at + make_interval(mins => t.max_duration_minutes) > v_now;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true, 'session_key', p_session_key, 'reused', true, 'created', false,
      'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint
    );
  END IF;

  -- A key that exists but is not reusable is over for good; report that
  -- before the quota so a client never retries an ended session.
  IF EXISTS (
    SELECT 1 FROM public.terminal_sessions t WHERE t.session_key = p_session_key
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_ended');
  END IF;

  SELECT public.terminal_count_active_sessions(p_org_id, v_now) INTO v_active;
  IF v_active >= p_max_concurrency THEN
    RETURN jsonb_build_object('ok', false, 'error', 'concurrency_limit', 'active', v_active, 'limit', p_max_concurrency);
  END IF;

  INSERT INTO public.terminal_sessions (
    session_key, owner_org, app_id, apikey_id, status, max_duration_minutes, started_at
  )
  VALUES (
    p_session_key, p_org_id, p_app_id, p_apikey_id, 'active', p_max_duration_minutes, v_now
  )
  RETURNING started_at INTO v_started_at;

  RETURN jsonb_build_object(
    'ok', true, 'session_key', p_session_key, 'created', true, 'reused', false,
    'started_at_ms', floor(extract(epoch FROM v_started_at) * 1000)::bigint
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
  v_minutes integer;
  v_ended_at timestamptz;
BEGIN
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

  -- p_ended_at is the original teardown time, so a finish retried after a DB
  -- outage bills up to the teardown, not up to the retry. It is clamped to
  -- [started_at, now()]; NULL means now().
  v_ended_at := LEAST(now(), GREATEST(v_row.started_at, coalesce(p_ended_at, now())));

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
      updated_at = now(),
      billed_minutes = v_minutes,
      teardown_reason = left(coalesce(p_reason, 'normal'), 120)
  WHERE session_key = p_session_key;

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
  v_started_at_ms bigint;
BEGIN
  UPDATE public.terminal_sessions
  SET ws_connect_token_hash = NULL,
      ws_connect_token_expires_at = NULL,
      updated_at = now()
  WHERE session_key = p_session_key
    AND status = 'active'
    AND ws_connect_token_hash = p_token_hash
    AND ws_connect_token_expires_at IS NOT NULL
    AND ws_connect_token_expires_at > now()
    AND started_at + make_interval(mins => max_duration_minutes) > now()
  RETURNING floor(extract(epoch FROM started_at) * 1000)::bigint INTO v_started_at_ms;
  RETURN v_started_at_ms;
END;
$$;

ALTER FUNCTION public.terminal_session_consume_ws_token(text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.terminal_session_consume_ws_token(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.terminal_session_consume_ws_token(text, text) FROM anon;
REVOKE ALL ON FUNCTION public.terminal_session_consume_ws_token(text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.terminal_session_consume_ws_token(text, text) TO service_role;