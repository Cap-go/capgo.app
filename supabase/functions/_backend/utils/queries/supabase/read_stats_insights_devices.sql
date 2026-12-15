WITH input AS (
  SELECT
    :hasActions::boolean AS has_actions,
    :actions::public.stats_action[] AS actions,
    :versionName::nullable(text) AS version_name
)
SELECT
  s.action::text AS action,
  s.device_id,
  COUNT(*)::text AS total,
  COALESCE((ARRAY_AGG(s.version_name ORDER BY s.created_at DESC))[1], 'unknown') AS version_name,
  MAX(s.created_at)::text AS last_seen
FROM public.stats s
CROSS JOIN input
WHERE s.app_id = :appId
  AND s.created_at >= :startDate::timestamptz
  AND s.created_at < :endDate::timestamptz
  AND (NOT input.has_actions OR s.action = ANY(input.actions))
  AND (input.version_name IS NULL OR s.version_name = input.version_name)
GROUP BY s.action, s.device_id
ORDER BY COUNT(*) DESC
LIMIT 30
