SELECT id, logo
FROM public.orgs
WHERE id = ANY(:orgIds::uuid[])
