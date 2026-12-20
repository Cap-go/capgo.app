WITH input AS (
  SELECT
    :hasActions::boolean AS has_actions,
    :actions::public.stats_action[] AS actions,
    :versionName::nullable(text) AS version_name
)
SELECT
  TO_CHAR(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
  s.action::text AS action,
  COUNT(*)::text AS total
FROM public.stats s
CROSS JOIN input
WHERE s.app_id = :appId
  AND s.created_at >= :startDate::timestamptz
  AND s.created_at < :endDate::timestamptz
  AND (NOT input.has_actions OR s.action = ANY(input.actions))
  AND (input.version_name IS NULL OR s.version_name = input.version_name)
GROUP BY 1, 2
ORDER BY 1 ASC, COUNT(*) DESC
