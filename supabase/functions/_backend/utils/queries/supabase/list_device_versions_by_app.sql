SELECT device_id, version_name
FROM public.devices
WHERE app_id = :appId
