SELECT orgs.created_by
FROM public.orgs
WHERE orgs.id = :orgId
