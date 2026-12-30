UPDATE public.build_requests AS br
SET
  status = :status,
  last_error = :lastError,
  updated_at = :updatedAt::timestamptz
FROM ROWS FROM (
  pg_catalog.unnest(:ids::uuid[]),
  pg_catalog.unnest(:previousStatuses::text[])
) AS target(id, previous_status)
WHERE br.id = target.id
  AND br.status = target.previous_status
RETURNING br.id
