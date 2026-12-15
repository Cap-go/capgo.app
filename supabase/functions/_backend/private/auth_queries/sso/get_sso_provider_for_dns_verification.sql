SELECT id, org_id, domain, dns_verification_token, status
FROM public.sso_providers
WHERE id = :providerId
