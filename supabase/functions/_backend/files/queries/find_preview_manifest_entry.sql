SELECT s3_path, file_name
FROM public.version_manifest
WHERE app_version_id = :versionId AND file_name = ANY(:fileNames::text[])
LIMIT 1
