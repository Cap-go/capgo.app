SELECT provider, status, config, secret_ref, secret_ciphertext
FROM public.notification_provider_configs
WHERE app_id = :appId
  AND status = 'configured'
ORDER BY provider ASC
