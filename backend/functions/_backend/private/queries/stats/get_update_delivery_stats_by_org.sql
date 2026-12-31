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
  WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')
    AND s.created_at < :endExclusive::timestamptz
    AND s.action = ANY(:timingActions::public.stats_action[])
    AND s.app_id IN (SELECT apps.app_id FROM public.apps WHERE apps.owner_org = :orgId::uuid)
),
paired AS (
  SELECT
    s.app_id,
    s.device_id,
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
delivery_candidates AS (
  SELECT
    p.created_at,
    p.app_id,
    p.device_id,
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
  WHERE p.action = ANY(:endActions::public.stats_action[])
    AND p.created_at >= input.start_at
),
deliveries AS (
  SELECT
    to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
    app_id,
    device_id,
    duration_ms
  FROM delivery_candidates
  WHERE duration_ms IS NOT NULL
    AND duration_ms >= 0
    AND duration_ms <= 7200000
),
daily AS (
  SELECT
    day,
    count(*)::integer AS samples,
    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms
  FROM deliveries
  GROUP BY day
),
overview AS (
  SELECT
    count(*)::integer AS samples,
    count(DISTINCT (app_id, device_id))::integer AS devices,
    percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms) AS p50_ms,
    percentile_cont(0.75) WITHIN GROUP (ORDER BY duration_ms) AS p75_ms,
    percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
    percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99_ms
  FROM deliveries
)
SELECT
  COALESCE(
    (SELECT json_agg(row_to_json(d) ORDER BY d.day) FROM daily d),
    '[]'::json
  ) AS daily,
  COALESCE(
    (SELECT row_to_json(o) FROM overview o),
    json_build_object(
      'samples', 0,
      'devices', 0,
      'p50_ms', null,
      'p75_ms', null,
      'p95_ms', null,
      'p99_ms', null
    )
  ) AS overview
