SELECT id, disable_auto_update, version
FROM public.channels
WHERE app_id = :appId AND name = :channel
LIMIT 2
