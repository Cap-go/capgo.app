SELECT apps.app_id AS "publicAppId",
       apps.owner_org AS "ownerOrg"
FROM public.apps
WHERE apps.id = :appId
LIMIT 1
