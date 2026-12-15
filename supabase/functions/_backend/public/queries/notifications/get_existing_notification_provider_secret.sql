SELECT secret_ciphertext
FROM public.notification_provider_configs
WHERE app_id = :appId
  AND provider = :provider
LIMIT 1
