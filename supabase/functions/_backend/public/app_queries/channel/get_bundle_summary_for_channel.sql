SELECT id, name, min_update_version, checksum, deleted, native_packages
FROM public.app_versions
WHERE app_id = :appId AND id = :versionId::bigint
