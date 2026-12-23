SELECT id, name, checksum, session_key, manifest_count, r2_path, external_url
FROM public.app_versions
WHERE app_id = :appId AND id = :versionId
