SELECT id, org_id, provider_id, domain, status, enforce_sso
FROM public.sso_providers
WHERE id = :id
