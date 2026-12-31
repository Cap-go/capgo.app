-- BuildTimeCard reads at most 367 UTC dates, including both endpoints.
-- Keep build_logs RLS and the caller's exact scope, including detached app logs for orgs.
CREATE FUNCTION public.get_build_time_daily_seconds(
  p_start timestamptz,
  p_end timestamptz,
  p_org_id uuid DEFAULT NULL,
  p_app_id varchar DEFAULT NULL
)
RETURNS TABLE(day_index integer, billable_seconds numeric)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF num_nonnulls(p_org_id, p_app_id) <> 1 OR p_app_id = '' OR p_app_id ~ '^[[:space:]]|[[:space:]]$' THEN
    RAISE EXCEPTION 'invalid_scope' USING ERRCODE = '22023';
  END IF;
  IF p_start IS NULL OR p_end IS NULL OR NOT isfinite(p_start) OR NOT isfinite(p_end)
    OR p_start <> date_trunc('day', p_start, 'UTC') OR p_end < p_start
    OR (p_end AT TIME ZONE 'UTC')::date - (p_start AT TIME ZONE 'UTC')::date > 366 THEN
    RAISE EXCEPTION 'invalid_window' USING ERRCODE = '22023';
  END IF;

  -- Keep separate plans for the (org_id, created_at) and (app_id, created_at) indexes.
  IF p_org_id IS NOT NULL THEN
    RETURN QUERY
    SELECT (l.created_at AT TIME ZONE 'UTC')::date - (p_start AT TIME ZONE 'UTC')::date,
           sum(l.billable_seconds)
    FROM public.build_logs AS l
    WHERE l.org_id = p_org_id
      AND l.created_at BETWEEN p_start AND p_end
    GROUP BY 1;
  ELSE
    RETURN QUERY
    SELECT (l.created_at AT TIME ZONE 'UTC')::date - (p_start AT TIME ZONE 'UTC')::date,
           sum(l.billable_seconds)
    FROM public.build_logs AS l
    WHERE l.app_id = p_app_id
      AND l.created_at BETWEEN p_start AND p_end
    GROUP BY 1;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_build_time_daily_seconds(timestamptz, timestamptz, uuid, varchar) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_build_time_daily_seconds(timestamptz, timestamptz, uuid, varchar) TO authenticated;
