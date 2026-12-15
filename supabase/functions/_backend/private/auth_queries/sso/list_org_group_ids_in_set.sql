SELECT id
FROM public.groups
WHERE org_id = :orgId
  AND id = ANY(:groupIds::uuid[])
