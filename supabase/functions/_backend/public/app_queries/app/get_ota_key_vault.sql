SELECT app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at
FROM public.app_ota_key_vault
WHERE app_id = :appId
