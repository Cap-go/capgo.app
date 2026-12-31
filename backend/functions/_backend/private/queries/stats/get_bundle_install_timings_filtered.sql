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
    COALESCE(s.action = ANY(:startActions::public.stats_action[]), FALSE) AS is_start,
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
paired AS (
  SELECT
    s.version_name,
    s.action,
    s.created_at,
    s.meta_duration_ms,
    MAX(CASE WHEN s.is_start THEN s.created_at END) OVER (
      PARTITION BY s.app_id, s.device_id, s.version_name
      ORDER BY s.created_at ASC, s.is_start DESC
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS last_start_at
  FROM scoped s
),
install_candidates AS (
  SELECT
    p.version_name,
    COALESCE(
      p.meta_duration_ms,
      CASE
        WHEN p.last_start_at > p.created_at - INTERVAL '2 hours'
          THEN EXTRACT(EPOCH FROM (p.created_at - p.last_start_at)) * 1000
        ELSE NULL
      END
    ) AS duration_ms
  FROM paired p
  CROSS JOIN input
  WHERE p.action = 'set'
    AND p.created_at >= input.start_at
),
install_timings AS (
  SELECT
    version_name,
    duration_ms
  FROM install_candidates
  WHERE duration_ms IS NOT NULL
    AND duration_ms >= 0
    AND duration_ms <= 7200000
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
