INSERT INTO public.notification_provider_configs (
  owner_org, app_id, provider, status, config, secret_ref, secret_ciphertext, created_by
)
VALUES (
  :ownerOrg::uuid,
  :appId,
  :provider,
  :status,
  :config::jsonb,
  :secretRef::nullable(text),
  :secretCiphertext::nullable(text),
  :createdBy::nullable(uuid)
)
ON CONFLICT (app_id, provider)
DO UPDATE SET
  updated_at = now(),
  status = EXCLUDED.status,
  config = EXCLUDED.config,
  secret_ref = EXCLUDED.secret_ref,
  secret_ciphertext = COALESCE(EXCLUDED.secret_ciphertext, notification_provider_configs.secret_ciphertext)
RETURNING id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext
