WITH input AS (
  SELECT
    :hasActions::boolean AS has_actions,
    :actions::public.stats_action[] AS actions,
    :versionName::nullable(text) AS version_name
)
SELECT
  s.action::text AS action,
  COUNT(*)::text AS total,
  COUNT(DISTINCT s.device_id)::text AS device_count,
  COUNT(DISTINCT s.version_name)::text AS version_count,
  MIN(s.created_at)::text AS first_seen,
  MAX(s.created_at)::text AS last_seen,
  COALESCE((ARRAY_AGG(s.version_name ORDER BY s.created_at DESC))[1], 'unknown') AS latest_version_name,
  COALESCE((ARRAY_AGG(s.device_id ORDER BY s.created_at DESC))[1], '') AS latest_device_id
FROM public.stats s
CROSS JOIN input
WHERE s.app_id = :appId
  AND s.created_at >= :startDate::timestamptz
  AND s.created_at < :endDate::timestamptz
  AND (NOT input.has_actions OR s.action = ANY(input.actions))
  AND (input.version_name IS NULL OR s.version_name = input.version_name)
GROUP BY s.action
ORDER BY COUNT(*) DESC
LIMIT 20
