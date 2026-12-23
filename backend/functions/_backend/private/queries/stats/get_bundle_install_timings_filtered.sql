WITH input AS (
  SELECT :startAt::timestamptz AS start_at
),
scoped AS (
  SELECT
    s.app_id,
    s.device_id,
    COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,
    s.action,
    s.created_at,
    CASE
      WHEN s.metadata ? 'duration_ms'
        AND s.metadata ->> 'duration_ms' ~ '^[0-9]+(\.[0-9]+)?$'
        AND char_length(s.metadata ->> 'duration_ms') <= 15
        THEN (s.metadata ->> 'duration_ms')::double precision
      WHEN s.metadata ? 'duration'
        AND s.metadata ->> 'duration' ~ '^[0-9]+(\.[0-9]+)?$'
        AND char_length(s.metadata ->> 'duration') <= 15
        THEN (s.metadata ->> 'duration')::double precision
      ELSE NULL
    END AS meta_duration_ms
  FROM public.stats s
  CROSS JOIN input
  WHERE s.app_id = :appId
    AND s.created_at >= (input.start_at - INTERVAL '2 hours')
    AND s.created_at < :endExclusive::timestamptz
    AND s.action = ANY(:timingActions::public.stats_action[])
    AND COALESCE(NULLIF(s.version_name, ''), 'unknown') = ANY(:versionNames::text[])
),
installs AS (
  SELECT s.*
  FROM scoped s
  CROSS JOIN input
  WHERE s.action = 'set'
    AND s.created_at >= input.start_at
),
starts AS (
  SELECT *
  FROM scoped
  WHERE action = ANY(:startActions::public.stats_action[])
),
install_timings AS (
  SELECT
    i.version_name,
    COALESCE(
      i.meta_duration_ms,
      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
    ) AS duration_ms
  FROM installs i
  LEFT JOIN LATERAL (
    SELECT s.created_at
    FROM starts s
    WHERE s.app_id = i.app_id
      AND s.device_id = i.device_id
      AND s.version_name = i.version_name
      AND s.created_at <= i.created_at
      AND s.created_at > i.created_at - INTERVAL '2 hours'
    ORDER BY s.created_at DESC
    LIMIT 1
  ) AS start_event ON TRUE
  WHERE COALESCE(
    i.meta_duration_ms,
    EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
  ) IS NOT NULL
    AND COALESCE(
      i.meta_duration_ms,
      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
    ) >= 0
    AND COALESCE(
      i.meta_duration_ms,
      EXTRACT(EPOCH FROM (i.created_at - start_event.created_at)) * 1000
    ) <= 7200000
)
SELECT
  version_name,
  count(*)::integer AS samples,
  percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
  percentile_cont(0.70) WITHIN GROUP (ORDER BY duration_ms) AS p70_ms,
  percentile_cont(0.90) WITHIN GROUP (ORDER BY duration_ms) AS p90_ms,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms
FROM install_timings
GROUP BY version_name
