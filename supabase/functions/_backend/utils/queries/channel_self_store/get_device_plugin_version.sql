SELECT plugin_version
FROM public.devices
WHERE app_id = :appId AND device_id = :deviceId
LIMIT 2
