SELECT apps.app_id AS "publicAppId",
       apps.owner_org AS "ownerOrg"
FROM public.apps
WHERE apps.id = :appId
  AND apps.owner_org = :orgId
LIMIT 1
