SELECT id, udid, name, status, apple_device_id
FROM public.build_ios_devices
WHERE app_id = :appId
ORDER BY created_at
