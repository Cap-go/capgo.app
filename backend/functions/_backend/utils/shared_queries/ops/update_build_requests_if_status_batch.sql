WITH locked AS MATERIALIZED (
  SELECT id
  FROM public.build_requests
  WHERE id = ANY(:ids::uuid[])
  ORDER BY id
  FOR UPDATE
)
UPDATE public.build_requests AS br
SET
  status = :status,
  last_error = :lastError,
  updated_at = :updatedAt::timestamptz
FROM locked
JOIN ROWS FROM (
  pg_catalog.unnest(:ids::uuid[]),
  pg_catalog.unnest(:previousStatuses::text[])
) AS target(id, previous_status)
  ON target.id = locked.id
WHERE br.id = locked.id
  AND br.status = target.previous_status
RETURNING br.id
