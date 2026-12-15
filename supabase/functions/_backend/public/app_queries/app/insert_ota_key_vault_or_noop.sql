WITH input AS (
  SELECT
    :appId::text AS app_id,
    :envelope::jsonb AS envelope,
    :publicKey::text AS public_key,
    :publicKeySha256::text AS public_key_sha256,
    :userId::uuid AS user_id
)
INSERT INTO public.app_ota_key_vault
  (app_id, envelope, public_key, public_key_sha256, created_by, updated_by)
SELECT
  input.app_id, input.envelope, input.public_key, input.public_key_sha256, input.user_id, input.user_id
FROM input
ON CONFLICT (app_id) DO UPDATE SET app_id = EXCLUDED.app_id
RETURNING
  app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at,
  (xmax = 0) AS inserted,
  (SELECT owner_org FROM public.apps WHERE app_id = public.app_ota_key_vault.app_id) AS owner_org
