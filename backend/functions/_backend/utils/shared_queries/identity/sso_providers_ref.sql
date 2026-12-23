SELECT id, org_id, domain, provider_id, status, enforce_sso, dns_verification_token, dns_verified_at, metadata_url,
  attribute_mapping, role_mapping, created_at, updated_at
FROM public.sso_providers
