SELECT cd.device_id, cd.channel_id
FROM public.channel_devices cd
WHERE cd.app_id = :appId
LIMIT :limit
