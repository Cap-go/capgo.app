SELECT id
FROM public.channels
WHERE app_id = :appId AND name = :channelName
LIMIT 1
