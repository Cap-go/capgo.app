SELECT id, org_id, domain, status
FROM public.sso_providers
WHERE id = :providerId
