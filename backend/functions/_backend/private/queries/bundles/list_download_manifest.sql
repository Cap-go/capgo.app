SELECT file_name, file_hash, s3_path
FROM public.version_manifest
WHERE app_version_id = :appVersionId::int8
LIMIT 10000
