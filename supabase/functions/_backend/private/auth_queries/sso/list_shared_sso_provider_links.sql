SELECT l.sso_provider_id AS provider_id,
       l.org_id,
       o.name AS org_name,
       l.role_mapping IS NOT NULL AS has_role_mapping,
       l.created_at
FROM public.sso_provider_org_links l
JOIN public.sso_providers p ON p.id = l.sso_provider_id
JOIN public.orgs o ON o.id = l.org_id
WHERE p.org_id = :orgId
ORDER BY o.name
