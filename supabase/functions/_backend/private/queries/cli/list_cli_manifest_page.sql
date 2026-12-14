SELECT file_name, file_hash
FROM public.version_manifest
WHERE app_version_id = :appVersionId::int8
ORDER BY id
LIMIT :limit::int
OFFSET :offset::int
