SELECT user_id, owner_org
FROM public.apps
WHERE app_id = :appId
LIMIT 2
