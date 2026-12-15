SELECT id
FROM public.apps
WHERE owner_org = :orgId
  AND id = ANY(:appIds::uuid[])
