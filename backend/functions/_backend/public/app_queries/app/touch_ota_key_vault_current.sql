UPDATE public.app_ota_key_vault
SET revision = revision
WHERE app_id = :appId
RETURNING app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at
