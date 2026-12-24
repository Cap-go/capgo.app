WITH input AS (
  SELECT
    :hasActions::boolean AS has_actions,
    :actions::public.stats_action[] AS actions,
    :versionName::nullable(text) AS version_name
)
SELECT
  s.action::text AS action,
  COALESCE(NULLIF(s.version_name, ''), 'unknown') AS version_name,
  COUNT(*)::text AS total,
  COUNT(DISTINCT s.device_id)::text AS device_count,
  MAX(s.created_at)::text AS last_seen
FROM public.stats s
CROSS JOIN input
WHERE s.app_id = :appId
  AND s.created_at >= :startDate::timestamptz
  AND s.created_at < :endDate::timestamptz
  AND (NOT input.has_actions OR s.action = ANY(input.actions))
  AND (input.version_name IS NULL OR s.version_name = input.version_name)
GROUP BY s.action, COALESCE(NULLIF(s.version_name, ''), 'unknown')
ORDER BY COUNT(*) DESC
LIMIT 30
