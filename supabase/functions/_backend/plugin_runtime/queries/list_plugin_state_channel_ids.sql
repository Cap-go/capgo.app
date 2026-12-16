SELECT id, allow_dev
FROM public.channels
WHERE app_id = :appId
