SELECT role_mapping
FROM public.sso_provider_org_links
WHERE sso_provider_id = :providerId
  AND org_id = :orgId
FOR UPDATE
