SELECT provider_id, attribute_mapping, role_mapping
FROM public.sso_providers
WHERE id = :providerId
FOR UPDATE
