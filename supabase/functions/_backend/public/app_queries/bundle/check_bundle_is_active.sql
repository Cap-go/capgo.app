SELECT 1 AS ok
FROM public.app_versions
WHERE id = :id::bigint AND deleted = false
