WITH input AS (
  SELECT :createdBefore::timestamptz AS created_before
)
SELECT d.app_id
FROM public.deleted_apps d
CROSS JOIN input
WHERE (
  d.created_at < input.created_before
  OR d.created_at = d.deleted_at
)
  AND d.deleted_at >= input.created_before
ORDER BY d.app_id
LIMIT :rowLimit OFFSET :rowOffset
