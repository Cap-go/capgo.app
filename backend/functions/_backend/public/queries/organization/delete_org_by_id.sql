DELETE FROM public.orgs
WHERE id = :orgId
RETURNING id
