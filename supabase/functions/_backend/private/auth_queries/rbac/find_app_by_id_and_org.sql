SELECT apps.id,
       apps.app_id AS "publicAppId"
FROM public.apps
WHERE apps.id = :appId
  AND apps.owner_org = :orgId
LIMIT 1
