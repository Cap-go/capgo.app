SELECT id
FROM public.apps
WHERE app_id = :appId
  AND owner_org = :orgId
