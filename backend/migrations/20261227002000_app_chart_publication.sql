CREATE OR REPLACE FUNCTION public.get_app_chart_publication(p_app_id character varying)
RETURNS TABLE (app_id character varying, published_through timestamp without time zone)
LANGUAGE sql SECURITY DEFINER ROWS 1
SET search_path = ''
AS $$
  -- Only return timestamps already visible to the app reader. Never expose
  -- the organization's own publication time or its other refresh activity.
  -- A single output column becomes a scalar in the console. Echo the input
  -- so a pending result stays a row even when its timestamp is null.
  SELECT p_app_id, CASE
    WHEN o.stats_updated_at >= s.stats_updated_at THEN s.stats_updated_at
    ELSE NULL
  END
  FROM public.get_app_stats_refresh_state(p_app_id) AS s
  LEFT JOIN public.org_stats_refresh_state AS o ON o.org_id = s.owner_org
  -- PostgREST sessions have no console billing context.
  WHERE pg_catalog.current_setting('capgo.chart_billing_checked', true) = 'on';
$$;

REVOKE ALL ON FUNCTION public.get_app_chart_publication(character varying) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_app_chart_publication(character varying) TO authenticated, service_role;
