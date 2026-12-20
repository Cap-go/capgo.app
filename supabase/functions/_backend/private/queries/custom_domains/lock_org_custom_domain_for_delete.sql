SELECT provider_id, provider_route_id
FROM public.org_custom_domains
WHERE org_id = :orgId::uuid
FOR UPDATE
