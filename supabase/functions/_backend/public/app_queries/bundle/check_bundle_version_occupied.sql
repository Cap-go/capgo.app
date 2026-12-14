SELECT 1 AS ok
FROM public.app_versions
WHERE app_id = :appId AND name = :name
LIMIT 1
