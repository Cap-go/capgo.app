-- Bandwidth is unlimited on every plan.
--
-- Bandwidth usage stays recorded and visible (daily_bandwidth, usage charts
-- and the bandwidth columns of the metrics functions are unchanged), but it
-- no longer:
--   * blocks devices, downloads or actions (bandwidth_exceeded is never set
--     and no longer checked),
--   * counts toward plan fit (is_good_plan, find_best_plan_v3,
--     find_fit_plan_v3, is_good_plan_v5_org),
--   * counts toward plan usage percent (bandwidth_percent is 0 and is left
--     out of total_percent),
--   * costs credits (calculate_credit_cost and apply_usage_overage return 0
--     for bandwidth; its pricing tiers are kept only for billing history).
--
-- MAU, storage and build time behave exactly as before. Signatures are kept
-- so callers and generated types do not change.

-- ---------------------------------------------------------------------------
-- 1. Plan fit ignores bandwidth
-- ---------------------------------------------------------------------------

-- The bandwidth parameter is kept for compatibility and ignored.
CREATE OR REPLACE FUNCTION "public"."find_best_plan_v3"("mau" bigint, "bandwidth" double precision, "storage" double precision, "build_time_unit" bigint DEFAULT 0) RETURNS character varying
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN (
    SELECT name
    FROM public.plans
    WHERE (
      plans.mau >= find_best_plan_v3.mau
      AND plans.storage >= find_best_plan_v3.storage
      AND plans.build_time_unit >= find_best_plan_v3.build_time_unit
    ) OR plans.name = 'Enterprise'
    ORDER BY plans.mau
    LIMIT 1
  );
END;
$$;

-- The bandwidth parameter is kept for compatibility and ignored.
CREATE OR REPLACE FUNCTION "public"."find_fit_plan_v3"("mau" bigint, "bandwidth" bigint, "storage" bigint, "build_time_unit" bigint DEFAULT 0) RETURNS TABLE("name" character varying)
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN QUERY (SELECT plans.name FROM public.plans
    WHERE plans.mau >= find_fit_plan_v3.mau AND plans.storage >= find_fit_plan_v3.storage
      AND plans.build_time_unit >= find_fit_plan_v3.build_time_unit
      OR plans.name = 'Enterprise'
    ORDER BY plans.mau);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_plan_usage_and_fit(orgid uuid)
 RETURNS TABLE(is_good_plan boolean, total_percent double precision, mau_percent double precision, bandwidth_percent double precision, storage_percent double precision, build_time_percent double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_start_date date;
    v_end_date date;
    v_plan_mau bigint;
    v_plan_storage bigint;
    v_plan_build_time bigint;
    v_plan_name text;
    total_stats RECORD;
    percent_mau double precision;
    percent_storage double precision;
    percent_build_time double precision;
    v_is_good_plan boolean;
BEGIN
    SELECT
        p.mau + COALESCE(si.extra_mau, 0),
        p.storage,
        p.build_time_unit,
        p.name
    INTO v_plan_mau, v_plan_storage, v_plan_build_time, v_plan_name
    FROM public.orgs o
    LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
    LEFT JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
    WHERE o.id = orgid;

    SELECT
        (cycle.cycle_start AT TIME ZONE 'UTC')::date,
        (cycle.cycle_end AT TIME ZONE 'UTC')::date
    INTO v_start_date, v_end_date
    FROM public.get_org_billing_cycle(orgid) AS cycle;

    SELECT * INTO total_stats
    FROM public.get_total_metrics(orgid, v_start_date, v_end_date);

    percent_mau := public.convert_number_to_percent(total_stats.mau, v_plan_mau);
    percent_storage := public.convert_number_to_percent(total_stats.storage, v_plan_storage);
    percent_build_time := public.convert_number_to_percent(total_stats.build_time_unit, v_plan_build_time);

    IF v_plan_name IS NULL THEN
        v_is_good_plan := FALSE;
    ELSE
        v_is_good_plan := v_plan_mau >= total_stats.mau
            AND v_plan_storage >= total_stats.storage
            AND v_plan_build_time >= COALESCE(total_stats.build_time_unit, 0);
    END IF;

    -- Bandwidth is unlimited: 0% of the plan, never part of the total.
    RETURN QUERY SELECT
        v_is_good_plan,
        GREATEST(percent_mau, percent_storage, percent_build_time),
        percent_mau,
        0::double precision,
        percent_storage,
        percent_build_time;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_plan_usage_and_fit_uncached(orgid uuid)
 RETURNS TABLE(is_good_plan boolean, total_percent double precision, mau_percent double precision, bandwidth_percent double precision, storage_percent double precision, build_time_percent double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_start_date date;
    v_end_date date;
    v_plan_mau bigint;
    v_plan_storage bigint;
    v_plan_build_time bigint;
    v_plan_name text;
    total_stats RECORD;
    percent_mau double precision;
    percent_storage double precision;
    percent_build_time double precision;
    v_is_good_plan boolean;
BEGIN
    SELECT
        p.mau + COALESCE(si.extra_mau, 0),
        p.storage,
        p.build_time_unit,
        p.name
    INTO v_plan_mau, v_plan_storage, v_plan_build_time, v_plan_name
    FROM public.orgs o
    LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
    LEFT JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
    WHERE o.id = orgid;

    SELECT
        (cycle.cycle_start AT TIME ZONE 'UTC')::date,
        (cycle.cycle_end AT TIME ZONE 'UTC')::date
    INTO v_start_date, v_end_date
    FROM public.get_org_billing_cycle(orgid) AS cycle;

    SELECT * INTO total_stats
    FROM public.seed_org_metrics_cache(orgid, v_start_date, v_end_date);

    percent_mau := public.convert_number_to_percent(total_stats.mau, v_plan_mau);
    percent_storage := public.convert_number_to_percent(total_stats.storage, v_plan_storage);
    percent_build_time := public.convert_number_to_percent(total_stats.build_time_unit, v_plan_build_time);

    IF v_plan_name IS NULL THEN
        v_is_good_plan := FALSE;
    ELSE
        v_is_good_plan := v_plan_mau >= total_stats.mau
            AND v_plan_storage >= total_stats.storage
            AND v_plan_build_time >= COALESCE(total_stats.build_time_unit, 0);
    END IF;

    -- Bandwidth is unlimited: 0% of the plan, never part of the total.
    RETURN QUERY SELECT
        v_is_good_plan,
        GREATEST(percent_mau, percent_storage, percent_build_time),
        percent_mau,
        0::double precision,
        percent_storage,
        percent_build_time;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_plan_usage_percent_detailed(orgid uuid)
 RETURNS TABLE(total_percent double precision, mau_percent double precision, bandwidth_percent double precision, storage_percent double precision, build_time_percent double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_start_date date;
  v_end_date date;
  v_plan_mau bigint;
  v_plan_storage bigint;
  v_plan_build_time bigint;
  total_stats record;
  percent_mau double precision;
  percent_storage double precision;
  percent_build_time double precision;
  v_tx_read_only boolean := current_setting('transaction_read_only') = 'on';
BEGIN
  IF NOT public.is_internal_request_role(public.current_request_role())
    AND NOT public.rbac_check_permission_request(
      public.rbac_perm_org_read_billing(),
      get_plan_usage_percent_detailed.orgid,
      NULL::character varying,
      NULL::bigint
    )
  THEN
    RETURN;
  END IF;

  SELECT
    p.mau + COALESCE(si.extra_mau, 0),
    p.storage,
    p.build_time_unit
  INTO v_plan_mau, v_plan_storage, v_plan_build_time
  FROM public.orgs o
  LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
  LEFT JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
  WHERE o.id = orgid;

  SELECT
    (cycle.cycle_start AT TIME ZONE 'UTC')::date,
    (cycle.cycle_end AT TIME ZONE 'UTC')::date
  INTO v_start_date, v_end_date
  FROM public.get_org_billing_cycle(orgid) AS cycle;

  IF v_tx_read_only THEN
    SELECT * INTO total_stats
    FROM public.calculate_org_metrics_cache_entry(orgid, v_start_date, v_end_date);
  ELSE
    SELECT * INTO total_stats
    FROM public.get_total_metrics(orgid, v_start_date, v_end_date);
  END IF;

  percent_mau := public.convert_number_to_percent(total_stats.mau, v_plan_mau);
  percent_storage := public.convert_number_to_percent(total_stats.storage, v_plan_storage);
  percent_build_time := public.convert_number_to_percent(total_stats.build_time_unit, v_plan_build_time);

  -- Bandwidth is unlimited: 0% of the plan, never part of the total.
  RETURN QUERY
  SELECT
    GREATEST(percent_mau, percent_storage, percent_build_time),
    percent_mau,
    0::double precision,
    percent_storage,
    percent_build_time;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_plan_usage_percent_detailed(orgid uuid, cycle_start date, cycle_end date)
 RETURNS TABLE(total_percent double precision, mau_percent double precision, bandwidth_percent double precision, storage_percent double precision, build_time_percent double precision)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_plan_mau bigint;
  v_plan_storage bigint;
  v_plan_build_time bigint;
  total_stats record;
  percent_mau double precision;
  percent_storage double precision;
  percent_build_time double precision;
  v_tx_read_only boolean := current_setting('transaction_read_only') = 'on';
BEGIN
  IF NOT public.is_internal_request_role(public.current_request_role())
    AND NOT public.rbac_check_permission_request(
      public.rbac_perm_org_read_billing(),
      get_plan_usage_percent_detailed.orgid,
      NULL::character varying,
      NULL::bigint
    )
  THEN
    RETURN;
  END IF;

  SELECT p.mau + COALESCE(si.extra_mau, 0), p.storage, p.build_time_unit
  INTO v_plan_mau, v_plan_storage, v_plan_build_time
  FROM public.orgs o
  JOIN public.stripe_info si ON o.customer_id = si.customer_id
  JOIN public.plans p ON si.product_id IN (p.stripe_id, p.stripe_id_us)
  WHERE o.id = orgid;

  IF v_tx_read_only THEN
    SELECT * INTO total_stats
    FROM public.calculate_org_metrics_cache_entry(orgid, cycle_start, cycle_end);
  ELSE
    SELECT * INTO total_stats
    FROM public.get_total_metrics(orgid, cycle_start, cycle_end);
  END IF;

  percent_mau := public.convert_number_to_percent(total_stats.mau, v_plan_mau);
  percent_storage := public.convert_number_to_percent(total_stats.storage, v_plan_storage);
  percent_build_time := public.convert_number_to_percent(total_stats.build_time_unit, v_plan_build_time);

  -- Bandwidth is unlimited: 0% of the plan, never part of the total.
  RETURN QUERY
  SELECT
    GREATEST(percent_mau, percent_storage, percent_build_time),
    percent_mau,
    0::double precision,
    percent_storage,
    percent_build_time;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_good_plan_v5_org(orgid uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_product_id text;
  v_start_date date;
  v_end_date date;
  v_plan_name text;
  v_extra_mau bigint;
  total_metrics record;
BEGIN
  IF NOT public.is_internal_request_role(public.current_request_role())
    AND NOT public.rbac_check_permission_request(public.rbac_perm_org_read(), orgid, NULL::character varying, NULL::bigint)
  THEN
    RETURN false;
  END IF;

  SELECT si.product_id, COALESCE(si.extra_mau, 0)
  INTO v_product_id, v_extra_mau
  FROM public.orgs o
  LEFT JOIN public.stripe_info si ON o.customer_id = si.customer_id
  WHERE o.id = orgid;

  SELECT
    (cycle.cycle_start AT TIME ZONE 'UTC')::date,
    (cycle.cycle_end AT TIME ZONE 'UTC')::date
  INTO v_start_date, v_end_date
  FROM public.get_org_billing_cycle(orgid) AS cycle;

  SELECT p.name INTO v_plan_name
  FROM public.plans p
  WHERE v_product_id IN (p.stripe_id, p.stripe_id_us);

  SELECT * INTO total_metrics
  FROM public.get_total_metrics(orgid, v_start_date, v_end_date);

  -- Bandwidth is unlimited and never part of the plan fit.
  RETURN EXISTS (
    SELECT 1
    FROM public.plans p
    WHERE p.name = v_plan_name
      AND p.mau + v_extra_mau >= total_metrics.mau
      AND p.storage >= total_metrics.storage
      AND p.build_time_unit >= COALESCE(total_metrics.build_time_unit, 0)
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 2. Bandwidth never blocks an action
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "public"."is_bandwidth_exceeded_by_org"("org_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
BEGIN
  -- Bandwidth is unlimited on every plan.
  RETURN false;
END;
$$;

-- The two-argument overload delegates to this one.
CREATE OR REPLACE FUNCTION public.is_paying_and_good_plan_org_action(orgid uuid, actions public.action_type[], appid character varying)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  org_customer_id text;
  result boolean;
  has_credits boolean;
BEGIN
  IF NOT public.is_internal_request_role(public.current_request_role()) THEN
    IF appid IS NOT NULL THEN
      IF NOT public.rbac_check_permission_request(public.rbac_perm_app_read(), orgid, appid, NULL::bigint) THEN
        RETURN false;
      END IF;
    ELSIF NOT public.rbac_check_permission_request(public.rbac_perm_org_read(), orgid, NULL::character varying, NULL::bigint) THEN
      RETURN false;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.usage_credit_balances ucb
    WHERE ucb.org_id = orgid
      AND COALESCE(ucb.available_credits, 0) > 0
  ) INTO has_credits;

  IF has_credits THEN
    RETURN true;
  END IF;

  SELECT o.customer_id INTO org_customer_id
  FROM public.orgs o
  WHERE o.id = orgid;

  -- Bandwidth is unlimited: the 'bandwidth' action never blocks.
  SELECT (si.trial_at > now()) OR (si.status = 'succeeded' AND NOT (
      (si.mau_exceeded AND 'mau' = ANY(actions))
      OR (si.storage_exceeded AND 'storage' = ANY(actions))
      OR (si.build_time_exceeded AND 'build_time' = ANY(actions))
    ))
  INTO result
  FROM public.stripe_info si
  WHERE si.customer_id = org_customer_id
  LIMIT 1;

  RETURN COALESCE(result, false);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. The legacy CLI storage warning no longer checks bandwidth
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION "public"."get_organization_cli_warnings"("orgid" "uuid", "cli_version" "text") RETURNS "jsonb"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  messages jsonb[] := ARRAY[]::jsonb[];
  request_apikey text;
  api_key public.apikeys%ROWTYPE;
  fallback_app_id text;
  has_org_read boolean;
BEGIN
  has_org_read := public.cli_check_permission(
    permission_key := public.rbac_perm_org_read(),
    org_id := orgid
  );

  IF NOT has_org_read THEN
    SELECT public.get_apikey_header() INTO request_apikey;

    IF request_apikey IS NOT NULL AND request_apikey <> '' THEN
      SELECT *
      INTO api_key
      FROM public.find_apikey_by_value(request_apikey)
      LIMIT 1;

      IF api_key.id IS NOT NULL
        AND NOT public.is_apikey_expired(api_key.expires_at)
      THEN
        SELECT public.apps.app_id
        INTO fallback_app_id
        FROM public.role_bindings rb
        JOIN public.apps ON public.apps.id = rb.app_id
        WHERE rb.principal_type = public.rbac_principal_apikey()
          AND rb.principal_id = api_key.rbac_id
          AND rb.scope_type = public.rbac_scope_app()
          AND rb.app_id IS NOT NULL
          AND public.apps.owner_org = orgid
          AND (rb.expires_at IS NULL OR rb.expires_at > now())
        ORDER BY public.apps.app_id
        LIMIT 1;

        IF fallback_app_id IS NOT NULL THEN
          has_org_read := public.cli_check_permission(
            permission_key := public.rbac_perm_app_read(),
            org_id := orgid,
            app_id := fallback_app_id
          );
        END IF;
      END IF;
    END IF;
  END IF;

  IF NOT has_org_read THEN
    messages := array_append(messages, jsonb_build_object(
      'message', 'API key does not have read access to this organization',
      'fatal', true
    ));
    RETURN messages;
  END IF;

  IF (
    public.is_paying_and_good_plan_org_action(orgid, ARRAY['mau']::public.action_type[]) = true
    AND public.is_paying_and_good_plan_org_action(orgid, ARRAY['storage']::public.action_type[]) = false
  ) THEN
    messages := array_append(messages, jsonb_build_object(
      'message', 'You have exceeded your storage limit.\nUpload will fail, but you can still download your data.\nMAU limit is not exceeded.\nIn order to upload your plan, please upgrade your plan here: https://console.capgo.app/settings/plans.',
      'fatal', true
    ));
  END IF;

  -- Only valid semver (semver.org regex, cores capped at 9 digits for the int
  -- cast) is compared. Prereleases of 8.90.1 are already API-only builds, so
  -- only the release core is compared.
  IF cli_version ~ '^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(-(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(\.(0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(\+[0-9a-zA-Z-]+(\.[0-9a-zA-Z-]+)*)?$'
    AND string_to_array(substring(cli_version from '^\d+\.\d+\.\d+'), '.')::int[] < ARRAY[8, 90, 1]
  THEN
    messages := array_append(messages, jsonb_build_object(
      'message', 'Your @capgo/cli (' || cli_version || ') is outdated and will stop working in 2027.\nUpdate it: npm i -D @capgo/cli@latest (or pnpm/yarn/bun add -D @capgo/cli@latest), then commit your lockfile.\nPinned in CI? Bump the version there too. The latest CLI supports Capacitor 5 to 8.',
      'fatal', false
    ));
  END IF;

  RETURN messages;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Bandwidth never costs credits
-- ---------------------------------------------------------------------------

-- The bandwidth tiers in capgo_credits_steps are kept so past overage
-- events keep their credit_step_id for billing history. They are unused:
-- both functions below return 0 for bandwidth before reading any tier.

CREATE OR REPLACE FUNCTION public.calculate_credit_cost(
    p_metric public.credit_metric_type,
    p_overage_amount numeric,
    p_included_amount numeric
)
RETURNS TABLE (
    credit_step_id bigint,
    credit_cost_per_unit numeric,
    credits_required numeric
)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_step public.capgo_credits_steps%ROWTYPE;
  v_highest public.capgo_credits_steps%ROWTYPE;
  v_start numeric;
  v_end numeric;
  v_covered numeric := 0;
  v_slice numeric;
  v_units numeric;
  v_unit_factor numeric;
  v_total_credits numeric := 0;
  v_last_step_id bigint := NULL;
BEGIN
  -- Bandwidth is unlimited on every plan: it never costs credits.
  IF p_metric = 'bandwidth'::public.credit_metric_type THEN
    RETURN QUERY SELECT NULL::bigint, 0::numeric, 0::numeric;
    RETURN;
  END IF;

  IF p_overage_amount IS NULL OR p_overage_amount <= 0 THEN
    RETURN QUERY SELECT NULL::bigint, 0::numeric, 0::numeric;
    RETURN;
  END IF;

  v_start := GREATEST(COALESCE(p_included_amount, 0), 0);
  v_end := v_start + p_overage_amount;

  SELECT *
  INTO v_highest
  FROM public.capgo_credits_steps
  WHERE type = p_metric::text
    AND org_id IS NULL
  ORDER BY step_max DESC, step_min DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE WARNING 'No pricing steps found for metric: %', p_metric::text;
    RETURN QUERY SELECT NULL::bigint, 0::numeric, 0::numeric;
    RETURN;
  END IF;

  FOR v_step IN
    SELECT *
    FROM public.capgo_credits_steps
    WHERE type = p_metric::text
      AND org_id IS NULL
      AND step_max > v_start
      AND step_min < v_end
    ORDER BY step_min ASC
  LOOP
    v_slice := LEAST(v_end, v_step.step_max::numeric) - GREATEST(v_start, v_step.step_min::numeric);

    IF v_slice <= 0 THEN
      CONTINUE;
    END IF;

    v_unit_factor := GREATEST(NULLIF(v_step.unit_factor, 0), 1)::numeric;
    v_units := CEILING(v_slice / v_unit_factor);
    v_total_credits := v_total_credits + (v_units * v_step.price_per_unit::numeric);
    v_covered := v_covered + v_slice;
    v_last_step_id := v_step.id;
  END LOOP;

  -- Usage outside every tier range (gaps or above the top tier) is billed
  -- at the top tier price.
  IF v_covered < p_overage_amount THEN
    v_unit_factor := GREATEST(NULLIF(v_highest.unit_factor, 0), 1)::numeric;
    v_units := CEILING((p_overage_amount - v_covered) / v_unit_factor);
    v_total_credits := v_total_credits + (v_units * v_highest.price_per_unit::numeric);
    v_last_step_id := COALESCE(v_last_step_id, v_highest.id);
  END IF;

  RETURN QUERY SELECT
    v_last_step_id,
    v_total_credits / p_overage_amount,
    v_total_credits;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_usage_overage(
    p_org_id uuid,
    p_metric public.credit_metric_type,
    p_overage_amount numeric,
    p_billing_cycle_start timestamp with time zone,
    p_billing_cycle_end timestamp with time zone,
    p_details jsonb DEFAULT NULL,
    p_included_amount numeric DEFAULT 0
)
RETURNS TABLE (
    overage_amount numeric,
    credits_required numeric,
    credits_applied numeric,
    credits_remaining numeric,
    credit_step_id bigint,
    overage_covered numeric,
    overage_unpaid numeric,
    overage_event_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_calc RECORD;
  v_event_id uuid;
  v_remaining numeric := 0;
  v_applied numeric := 0;
  v_per_unit numeric := 0;
  v_available numeric;
  v_use numeric;
  v_balance numeric;
  v_overage_paid numeric := 0;
  v_existing_credits_debited numeric := 0;
  v_required numeric := 0;
  v_credits_to_apply numeric := 0;
  v_latest_event_id uuid;
  v_latest_overage_amount numeric;
  v_needs_new_record boolean := false;
  v_budget numeric;
  v_start numeric;
  v_end numeric;
  v_slice numeric;
  v_slice_cost numeric;
  v_unit_factor numeric;
  step_rec public.capgo_credits_steps%ROWTYPE;
  grant_rec public.usage_credit_grants%ROWTYPE;
BEGIN
  -- Bandwidth is unlimited on every plan: it never creates an overage
  -- event and never debits credits.
  IF p_metric = 'bandwidth'::public.credit_metric_type THEN
    RETURN QUERY SELECT 0::numeric, 0::numeric, 0::numeric, 0::numeric, NULL::bigint, 0::numeric, 0::numeric, NULL::uuid;
    RETURN;
  END IF;

  -- Early exit for invalid input
  IF p_overage_amount IS NULL OR p_overage_amount <= 0 THEN
    RETURN QUERY SELECT 0::numeric, 0::numeric, 0::numeric, 0::numeric, NULL::bigint, 0::numeric, 0::numeric, NULL::uuid;
    RETURN;
  END IF;

  -- Serialize concurrent calls for the same org + metric so the debited total
  -- read below always reflects committed debits from other callers.
  PERFORM pg_advisory_xact_lock(hashtextextended('apply_usage_overage:' || p_org_id::text || ':' || p_metric::text, 0));

  -- Price the overage at the tiers of the total volume it sits in:
  -- [p_included_amount, p_included_amount + p_overage_amount).
  SELECT *
  INTO v_calc
  FROM public.calculate_credit_cost(p_metric, p_overage_amount, COALESCE(p_included_amount, 0))
  LIMIT 1;

  -- If no pricing step found, create a single record and exit
  IF v_calc.credit_step_id IS NULL THEN
    -- Check if we already have a record for this cycle with NULL step
    SELECT uoe.id, uoe.overage_amount INTO v_latest_event_id, v_latest_overage_amount
    FROM public.usage_overage_events uoe
    WHERE uoe.org_id = p_org_id
      AND uoe.metric = p_metric
      AND uoe.credit_step_id IS NULL
      AND (uoe.billing_cycle_start IS NOT DISTINCT FROM p_billing_cycle_start::date)
      AND (uoe.billing_cycle_end IS NOT DISTINCT FROM p_billing_cycle_end::date)
    ORDER BY uoe.created_at DESC
    LIMIT 1;

    -- Only create new record if overage amount changed significantly (more than 1% or first record)
    IF v_latest_event_id IS NULL OR ABS(v_latest_overage_amount - p_overage_amount) / NULLIF(v_latest_overage_amount, 0) > 0.01 THEN
      INSERT INTO public.usage_overage_events (
        org_id,
        metric,
        overage_amount,
        credits_estimated,
        credits_debited,
        credit_step_id,
        billing_cycle_start,
        billing_cycle_end,
        details
      )
      VALUES (
        p_org_id,
        p_metric,
        p_overage_amount,
        0,
        0,
        NULL,
        p_billing_cycle_start,
        p_billing_cycle_end,
        p_details
      )
      RETURNING id INTO v_event_id;
    ELSE
      -- Reuse existing event
      v_event_id := v_latest_event_id;
    END IF;

    RETURN QUERY SELECT p_overage_amount, 0::numeric, 0::numeric, 0::numeric, NULL::bigint, 0::numeric, p_overage_amount, v_event_id;
    RETURN;
  END IF;

  v_per_unit := v_calc.credit_cost_per_unit;
  v_required := v_calc.credits_required;

  -- Get the most recent event for this cycle
  SELECT uoe.id, uoe.overage_amount
  INTO v_latest_event_id, v_latest_overage_amount
  FROM public.usage_overage_events uoe
  WHERE uoe.org_id = p_org_id
    AND uoe.metric = p_metric
    AND (uoe.billing_cycle_start IS NOT DISTINCT FROM p_billing_cycle_start::date)
    AND (uoe.billing_cycle_end IS NOT DISTINCT FROM p_billing_cycle_end::date)
  ORDER BY uoe.created_at DESC
  LIMIT 1;

  -- Calculate how many credits we can still try to apply
  -- Use credits_debited for this since it reflects actual consumption
  SELECT COALESCE(SUM(credits_debited), 0)
  INTO v_existing_credits_debited
  FROM public.usage_overage_events
  WHERE org_id = p_org_id
    AND metric = p_metric
    AND (billing_cycle_start IS NOT DISTINCT FROM p_billing_cycle_start::date)
    AND (billing_cycle_end IS NOT DISTINCT FROM p_billing_cycle_end::date);

  v_credits_to_apply := GREATEST(v_required - v_existing_credits_debited, 0);
  v_remaining := v_credits_to_apply;

  -- Determine if we need a new record:
  -- 1. No existing record for this cycle (first overage)
  -- 2. Overage amount changed significantly (more than 1%)
  -- 3. Unpaid credits remain AND a grant row can actually be consumed
  --    (same predicate as the apply loop: unexpired and not fully consumed)
  v_needs_new_record := v_latest_event_id IS NULL
    OR (v_latest_overage_amount IS NOT NULL
        AND ABS(v_latest_overage_amount - p_overage_amount) / NULLIF(v_latest_overage_amount, 0) > 0.01)
    OR (
      v_credits_to_apply > 0
      AND EXISTS (
        SELECT 1
        FROM public.usage_credit_grants
        WHERE org_id = p_org_id
          AND expires_at >= now()
          AND credits_consumed < credits_total
      )
    );

  -- Only create new record if needed
  IF v_needs_new_record THEN
    INSERT INTO public.usage_overage_events (
      org_id,
      metric,
      overage_amount,
      credits_estimated,
      credits_debited,
      credit_step_id,
      billing_cycle_start,
      billing_cycle_end,
      details
    )
    VALUES (
      p_org_id,
      p_metric,
      p_overage_amount,
      v_required,
      0,
      v_calc.credit_step_id,
      p_billing_cycle_start,
      p_billing_cycle_end,
      p_details
    )
    RETURNING id INTO v_event_id;

    -- Apply credits from available grants if any
    IF v_credits_to_apply > 0 THEN
      FOR grant_rec IN
        SELECT *
        FROM public.usage_credit_grants
        WHERE org_id = p_org_id
          AND expires_at >= now()
          AND credits_consumed < credits_total
        ORDER BY expires_at ASC, granted_at ASC
        FOR UPDATE
      LOOP
        EXIT WHEN v_remaining <= 0;

        v_available := grant_rec.credits_total - grant_rec.credits_consumed;
        IF v_available <= 0 THEN
          CONTINUE;
        END IF;

        v_use := LEAST(v_available, v_remaining);
        v_remaining := v_remaining - v_use;
        v_applied := v_applied + v_use;

        UPDATE public.usage_credit_grants
        SET credits_consumed = credits_consumed + v_use
        WHERE id = grant_rec.id;

        INSERT INTO public.usage_credit_consumptions (
          grant_id,
          org_id,
          overage_event_id,
          metric,
          credits_used
        )
        VALUES (
          grant_rec.id,
          p_org_id,
          v_event_id,
          p_metric,
          v_use
        );

        SELECT COALESCE(SUM(GREATEST(credits_total - credits_consumed, 0)), 0)
        INTO v_balance
        FROM public.usage_credit_grants
        WHERE org_id = p_org_id
          AND expires_at >= now();

        INSERT INTO public.usage_credit_transactions (
          org_id,
          grant_id,
          transaction_type,
          amount,
          balance_after,
          occurred_at,
          description,
          source_ref
        )
        VALUES (
          p_org_id,
          grant_rec.id,
          'deduction',
          -v_use,
          v_balance,
          now(),
          format('Overage deduction for %s usage', p_metric::text),
          jsonb_build_object('overage_event_id', v_event_id, 'metric', p_metric::text)
        );
      END LOOP;

      -- Update the event with actual credits applied
      UPDATE public.usage_overage_events
      SET credits_debited = v_applied
      WHERE id = v_event_id;
    END IF;
  ELSE
    -- Reuse latest event ID, no new record needed
    v_event_id := v_latest_event_id;
  END IF;

  -- Calculate how much overage is covered by credits. Walk the same tier
  -- slices as calculate_credit_cost: a blended rate would overstate the
  -- usage partial credits cover, since the cheaper tiers come last.
  v_budget := v_applied + v_existing_credits_debited;
  IF v_per_unit <= 0 OR v_budget >= v_required THEN
    v_overage_paid := p_overage_amount;
  ELSE
    v_start := GREATEST(COALESCE(p_included_amount, 0), 0);
    v_end := v_start + p_overage_amount;
    FOR step_rec IN
      SELECT *
      FROM public.capgo_credits_steps
      WHERE type = p_metric::text
        AND org_id IS NULL
        AND step_max > v_start
        AND step_min < v_end
      ORDER BY step_min ASC
    LOOP
      EXIT WHEN v_budget <= 0;

      v_slice := LEAST(v_end, step_rec.step_max::numeric) - GREATEST(v_start, step_rec.step_min::numeric);
      CONTINUE WHEN v_slice <= 0 OR step_rec.price_per_unit <= 0;

      v_unit_factor := GREATEST(NULLIF(step_rec.unit_factor, 0), 1)::numeric;
      v_slice_cost := CEILING(v_slice / v_unit_factor) * step_rec.price_per_unit::numeric;

      IF v_budget >= v_slice_cost THEN
        v_overage_paid := v_overage_paid + v_slice;
        v_budget := v_budget - v_slice_cost;
      ELSE
        v_overage_paid := v_overage_paid
          + FLOOR(v_budget / step_rec.price_per_unit::numeric) * v_unit_factor;
        v_budget := 0;
      END IF;
    END LOOP;
    v_overage_paid := LEAST(v_overage_paid, p_overage_amount);
  END IF;

  RETURN QUERY SELECT
    p_overage_amount,
    v_required,
    v_applied,
    GREATEST(v_required - v_existing_credits_debited - v_applied, 0),
    v_calc.credit_step_id,
    v_overage_paid,
    GREATEST(p_overage_amount - v_overage_paid, 0),
    v_event_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Clear every bandwidth block
-- ---------------------------------------------------------------------------

-- The stripe_info update triggers purge the plugin edge caches and refresh
-- the plugin KV state of the affected orgs.
UPDATE public.stripe_info
SET bandwidth_exceeded = false
WHERE bandwidth_exceeded;

-- is_good_plan, is_above_plan and plan_usage were stored while bandwidth
-- still counted (paid/Enterprise gating reads is_good_plan; an overage
-- covered by credits left is_above_plan and plan_usage set). Ask the regular
-- org stats refresh to recompute every such org with the new rules, so orgs
-- still over MAU, storage or build time stay above plan
-- (process_cron_stat_org_jobs picks requested orgs up).
-- clock_timestamp(): newer than any refresh completed while this migration
-- runs (now() is the transaction start).
UPDATE public.org_stats_refresh_state AS state
SET stats_refresh_requested_at = pg_catalog.timezone('UTC', pg_catalog.clock_timestamp())
FROM public.orgs AS org
INNER JOIN public.stripe_info AS si ON si.customer_id = org.customer_id
WHERE state.org_id = org.id
  AND (si.is_good_plan IS FALSE OR si.is_above_plan IS TRUE);
