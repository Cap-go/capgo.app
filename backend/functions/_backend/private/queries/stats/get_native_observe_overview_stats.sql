WITH input AS (
  SELECT :issueActions::public.stats_action[] AS issue_actions
),
filtered AS (
  SELECT
    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
    action,
    COALESCE(NULLIF(version_name, ''), 'unknown') AS version_name,
    device_id,
    CASE
      WHEN metadata ? 'duration_ms' AND metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration_ms')::double precision
      WHEN metadata ? 'duration' AND metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (metadata ->> 'duration')::double precision
      ELSE NULL
    END AS duration_ms
  FROM public.stats
  WHERE app_id = :appId
    AND created_at >= :startAt::timestamptz
    AND created_at < :endExclusive::timestamptz
    AND action = ANY(:actions::public.stats_action[])
)
SELECT
  count(*)::integer AS events,
  count(DISTINCT filtered.device_id)::integer AS devices,
  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,
  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,
  count(*) FILTER (WHERE filtered.action = 'app_launch_timeout'::public.stats_action)::integer AS launch_timeout_count,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p50_ms,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p50_ms,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms
FROM filtered
CROSS JOIN input
