SELECT
  vm.version_id,
  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size > 0) AS added_at,
  (pg_catalog.array_agg(vm.size ORDER BY vm.timestamp, vm.size DESC) FILTER (WHERE vm.size > 0))[1] AS size,
  pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) AS removed_at
FROM public.version_meta vm
WHERE vm.app_id = :appId
  AND vm.timestamp < :calculationEnd::timestamp
GROUP BY vm.version_id, vm.lifetime
HAVING NOT (
  pg_catalog.bool_or(vm.size > 0)
  AND COALESCE(pg_catalog.min(vm.timestamp) FILTER (WHERE vm.size < 0) < :earliestCycleStart::timestamp - INTERVAL '1 day', false)
)
