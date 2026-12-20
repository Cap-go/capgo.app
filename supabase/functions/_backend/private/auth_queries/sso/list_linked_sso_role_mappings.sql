SELECT role_mapping
FROM public.sso_provider_org_links
WHERE sso_provider_id = :providerId
  AND role_mapping IS NOT NULL
  AND org_id IS DISTINCT FROM :excludedOrgId::nullable(uuid)
