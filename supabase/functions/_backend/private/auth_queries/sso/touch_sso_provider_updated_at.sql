UPDATE public.sso_providers
SET updated_at = now()
WHERE id = :providerId
