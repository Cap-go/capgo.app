SELECT id, org_id, domain, status, provider_id, role_mapping
FROM public.sso_providers
WHERE domain = :domain
  AND status = 'active'
