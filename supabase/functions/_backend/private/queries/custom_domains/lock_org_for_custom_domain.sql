SELECT id
FROM public.orgs
WHERE id = :orgId::uuid
FOR UPDATE
