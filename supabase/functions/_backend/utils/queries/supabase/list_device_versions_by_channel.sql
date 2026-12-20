SELECT device_id, version_name
FROM public.devices
WHERE app_id = :appId AND default_channel = :channelName
