SELECT id, name, deleted
FROM public.app_versions
WHERE app_id = :appId AND id = :versionId::bigint
