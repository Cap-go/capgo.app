SELECT id, created_at, updated_at, owner_org::text, app_id, provider, status, config, secret_ref, secret_ciphertext
FROM public.notification_provider_configs
WHERE app_id = :appId
ORDER BY provider ASC
