WITH input AS (
  SELECT :issueActions::public.stats_action[] AS issue_actions
),
filtered AS (
  SELECT
    to_char(date_trunc('day', stats.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
    stats.action,
    COALESCE(NULLIF(stats.version_name, ''), 'unknown') AS version_name,
    COALESCE(NULLIF(devices.platform::text, ''), 'unknown') AS platform,
    COALESCE(NULLIF(devices.default_channel, ''), 'unknown') AS channel_name,
    stats.device_id,
    CASE
      WHEN stats.metadata ? 'duration_ms' AND stats.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$' THEN (stats.metadata ->> 'duration_ms')::double precision
      WHEN stats.metadata ? 'duration' AND stats.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$' THEN (stats.metadata ->> 'duration')::double precision
      ELSE NULL
    END AS duration_ms
  FROM public.stats
  LEFT JOIN public.devices
    ON devices.app_id = stats.app_id
    AND devices.device_id = stats.device_id
  WHERE stats.app_id = :appId
    AND stats.created_at >= :startAt::timestamptz
    AND stats.created_at < :endExclusive::timestamptz
    AND stats.action = ANY(:actions::public.stats_action[])
)
SELECT
  filtered.version_name,
  filtered.platform,
  filtered.channel_name,
  count(*)::integer AS events,
  count(DISTINCT filtered.device_id)::integer AS devices,
  count(*) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS issue_count,
  count(DISTINCT filtered.device_id) FILTER (WHERE filtered.action = ANY(input.issue_actions))::integer AS affected_devices,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'app_launch_ready'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS launch_p90_ms,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY filtered.duration_ms) FILTER (WHERE filtered.action = 'webview_page_loaded'::public.stats_action AND filtered.duration_ms IS NOT NULL) AS webview_load_p90_ms
FROM filtered
CROSS JOIN input
GROUP BY filtered.version_name, filtered.platform, filtered.channel_name
ORDER BY events DESC, filtered.version_name ASC, filtered.platform ASC, filtered.channel_name ASC
LIMIT 36
