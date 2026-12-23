SELECT p.id AS provider_id,
       p.domain,
       p.status,
       p.org_id AS owner_org_id,
       o.name AS owner_org_name,
       l.role_mapping,
       l.created_at
FROM public.sso_provider_org_links l
JOIN public.sso_providers p ON p.id = l.sso_provider_id
JOIN public.orgs o ON o.id = p.org_id
WHERE l.org_id = :orgId
ORDER BY p.domain
