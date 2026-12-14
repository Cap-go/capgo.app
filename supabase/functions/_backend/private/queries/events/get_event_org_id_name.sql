SELECT id, name
FROM public.orgs
WHERE id = :orgId::uuid
LIMIT 2
