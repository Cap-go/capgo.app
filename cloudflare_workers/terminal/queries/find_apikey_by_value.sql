SELECT id, user_id, rbac_id, expires_at
FROM public.find_apikey_by_value(:apiKey::text)
