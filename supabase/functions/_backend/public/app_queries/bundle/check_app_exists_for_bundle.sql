SELECT app_id
FROM public.apps
WHERE app_id = :appId
LIMIT 2
