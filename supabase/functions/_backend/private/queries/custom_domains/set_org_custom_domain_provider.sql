UPDATE public.org_custom_domains
SET provider_id = :providerId,
    provider_route_id = :providerRouteId::nullable(text)
WHERE org_id = :orgId::uuid
