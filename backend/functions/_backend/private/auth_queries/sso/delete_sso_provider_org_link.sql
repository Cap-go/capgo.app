DELETE FROM public.sso_provider_org_links
WHERE sso_provider_id = :providerId
  AND org_id = :orgId
RETURNING 1 AS ok
