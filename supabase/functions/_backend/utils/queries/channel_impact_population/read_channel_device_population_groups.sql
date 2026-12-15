WITH input AS (
  SELECT :into::text[] AS into_ids
)
SELECT
  d.platform::text AS platform,
  COALESCE(d.version_build, '') AS version_build,
  d.version_name,
  d.plugin_version,
  d.is_prod,
  d.is_emulator,
  lower(d.device_id) = ANY(input.into_ids) AS forced,
  COALESCE(d.key_id, '') AS key_id,
  count(*)::int AS device_count,
  (array_agg(d.device_id ORDER BY d.updated_at DESC))[1] AS sample_device_id,
  max(d.updated_at) AS last_seen
FROM public.devices d
CROSS JOIN input
WHERE d.app_id = :appId
  AND d.updated_at > :windowStart::timestamptz
  AND (
    (
      (d.default_channel = :channelName OR ((d.default_channel IS NULL OR d.default_channel = '') AND d.platform::text = ANY(:defaultPlatforms::text[])))
      AND NOT (lower(d.device_id) = ANY(:elsewhere::text[]))
    )
    OR lower(d.device_id) = ANY(input.into_ids)
  )
GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
ORDER BY device_count DESC
LIMIT :maxGroups
