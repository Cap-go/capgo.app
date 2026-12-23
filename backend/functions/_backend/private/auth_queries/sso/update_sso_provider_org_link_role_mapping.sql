UPDATE public.sso_provider_org_links
SET role_mapping = :roleMapping::nullable(jsonb),
    updated_at = now()
WHERE sso_provider_id = :providerId
  AND org_id = :orgId
RETURNING sso_provider_id AS provider_id, org_id, role_mapping, created_at
