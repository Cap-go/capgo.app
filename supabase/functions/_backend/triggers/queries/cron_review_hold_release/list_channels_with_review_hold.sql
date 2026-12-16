SELECT
  c.id,
  c.app_id,
  c.name,
  c.review_hold_versions
FROM public.channels c
WHERE pg_catalog.cardinality(c.review_hold_versions) > 0
  AND c.ios = true
ORDER BY c.app_id ASC, c.id ASC
LIMIT :maxRows::bigint
