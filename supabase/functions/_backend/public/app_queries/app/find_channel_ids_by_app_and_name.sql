SELECT id
FROM public.channels
WHERE app_id = :appId AND name = :name
LIMIT 2
