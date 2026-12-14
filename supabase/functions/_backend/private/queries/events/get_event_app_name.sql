SELECT name
FROM public.apps
WHERE app_id = :appId
LIMIT 2
