SELECT id, name, app_id, owner_org, storage_provider, deleted, r2_path, session_key, checksum, native_packages, min_update_version, updated_at
FROM public.app_versions
WHERE id = :versionId::bigint
