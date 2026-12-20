SELECT id, session_key, manifest_count
FROM public.app_versions
WHERE app_id = :appId AND id = :versionId
