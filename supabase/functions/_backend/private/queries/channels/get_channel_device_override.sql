SELECT app_id, channel_id, owner_org
FROM public.channel_devices
WHERE device_id = :deviceId AND app_id = :appId
