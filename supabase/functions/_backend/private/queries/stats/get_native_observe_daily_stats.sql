WITH filtered AS (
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
  day,
  action::text AS action,
  count(*)::integer AS events,
  count(DISTINCT device_id)::integer AS devices,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p50_ms,
  percentile_cont(0.9) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p90_ms,
  percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE duration_ms IS NOT NULL) AS p99_ms
FROM filtered
GROUP BY day, action
ORDER BY day ASC, action ASC
