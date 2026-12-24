SELECT id
FROM public.orgs
WHERE id = :orgId
FOR UPDATE
