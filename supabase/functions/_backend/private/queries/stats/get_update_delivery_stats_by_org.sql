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
  WHERE s.created_at >= (input.start_at - INTERVAL '2 hours')
    AND s.created_at < :endExclusive::timestamptz
    AND s.action = ANY(:timingActions::public.stats_action[])
    AND s.app_id IN (SELECT apps.app_id FROM public.apps WHERE apps.owner_org = :orgId::uuid)
),
ends AS (
  SELECT s.*
  FROM scoped s
  CROSS JOIN input
  WHERE s.action = ANY(:endActions::public.stats_action[])
    AND s.created_at >= input.start_at
),
starts AS (
  SELECT *
  FROM scoped
  WHERE action = ANY(:startActions::public.stats_action[])
),
deliveries AS (
  SELECT
    to_char(date_trunc('day', e.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
    e.app_id,
    e.device_id,
    COALESCE(
      e.meta_duration_ms,
      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
    ) AS duration_ms
  FROM ends e
  LEFT JOIN LATERAL (
    SELECT s.created_at
    FROM starts s
    WHERE s.app_id = e.app_id
      AND s.device_id = e.device_id
      AND s.version_name = e.version_name
      AND s.created_at <= e.created_at
      AND s.created_at > e.created_at - INTERVAL '2 hours'
    ORDER BY s.created_at DESC
    LIMIT 1
  ) AS start_event ON TRUE
  WHERE COALESCE(
    e.meta_duration_ms,
    EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
  ) IS NOT NULL
    AND COALESCE(
      e.meta_duration_ms,
      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
    ) >= 0
    AND COALESCE(
      e.meta_duration_ms,
      EXTRACT(EPOCH FROM (e.created_at - start_event.created_at)) * 1000
    ) <= 7200000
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
