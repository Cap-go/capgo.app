SELECT id, org_id, domain, status, enforce_sso, provider_id, updated_at, metadata_url, metadata_xml, attribute_mapping, role_mapping
FROM public.sso_providers
WHERE id = :id
