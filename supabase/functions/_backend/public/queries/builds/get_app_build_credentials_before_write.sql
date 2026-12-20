SELECT id, platform, ciphertext, key_version, summary, created_at, updated_at, created_by
FROM public.app_build_credentials
WHERE app_id = :appId AND platform = :platform
