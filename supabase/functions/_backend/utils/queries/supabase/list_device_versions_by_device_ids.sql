SELECT device_id, version_name
FROM public.devices
WHERE app_id = :appId AND device_id = ANY(:deviceIds::text[])
