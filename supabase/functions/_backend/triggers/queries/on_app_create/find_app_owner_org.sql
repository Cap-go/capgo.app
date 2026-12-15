SELECT apps.owner_org
FROM public.apps
WHERE (apps.id = :id OR apps.app_id = :appId)
LIMIT 1
