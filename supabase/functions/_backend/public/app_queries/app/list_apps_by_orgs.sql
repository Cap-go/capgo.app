SELECT *
FROM public.apps
WHERE owner_org = ANY(:orgIds::uuid[])
LIMIT LEAST(:limit::bigint, 1000) OFFSET :offset::bigint
