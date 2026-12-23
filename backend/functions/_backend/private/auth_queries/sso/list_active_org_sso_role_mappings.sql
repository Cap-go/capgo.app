WITH input AS (
  SELECT :orgId::uuid AS org_id
)
SELECT p.provider_id, p.role_mapping
FROM input
INNER JOIN public.sso_providers p ON p.org_id = input.org_id
WHERE p.status = 'active'
  AND p.provider_id IS NOT NULL
  AND p.role_mapping IS NOT NULL
UNION ALL
SELECT p.provider_id, l.role_mapping
FROM input
INNER JOIN public.sso_provider_org_links l ON l.org_id = input.org_id
JOIN public.sso_providers p ON p.id = l.sso_provider_id
WHERE p.status = 'active'
  AND p.provider_id IS NOT NULL
  AND l.role_mapping IS NOT NULL
