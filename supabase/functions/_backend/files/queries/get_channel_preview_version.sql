SELECT version
FROM public.channels
WHERE app_id = :appId AND id = :channelId
