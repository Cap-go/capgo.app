SELECT id, app_id, name, owner_org, user_id, created_at, updated_at, deleted, deleted_at, external_url, checksum,
  session_key, storage_provider, min_update_version, native_packages, r2_path, link, manifest_count, key_id, cli_version,
  created_by_apikey_rbac_id
FROM public.app_versions
