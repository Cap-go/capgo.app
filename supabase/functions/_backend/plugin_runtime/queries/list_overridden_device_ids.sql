SELECT device_id
FROM public.channel_devices
WHERE app_id = :appId
LIMIT :rowLimit
