UPDATE public.sso_providers
SET provider_id = :externalProviderId
WHERE id = :id
