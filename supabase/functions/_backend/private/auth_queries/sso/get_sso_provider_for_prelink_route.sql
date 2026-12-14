SELECT id, org_id, domain, provider_id, status
FROM public.sso_providers
WHERE id = :providerId
