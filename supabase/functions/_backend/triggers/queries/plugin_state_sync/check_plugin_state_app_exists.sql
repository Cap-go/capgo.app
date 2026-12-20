SELECT 1 AS found
FROM public.apps
WHERE app_id = :appId
LIMIT 1
