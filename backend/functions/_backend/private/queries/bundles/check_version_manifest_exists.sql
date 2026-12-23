SELECT 1 AS exists
FROM public.version_manifest
WHERE app_version_id = :appVersionId::int8
LIMIT 1
