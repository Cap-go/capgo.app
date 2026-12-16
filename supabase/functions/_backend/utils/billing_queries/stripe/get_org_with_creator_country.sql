SELECT o.*, u.country AS creator_country
FROM public.orgs o
LEFT JOIN public.users u ON u.id = o.created_by
WHERE o.id = :orgId::uuid
