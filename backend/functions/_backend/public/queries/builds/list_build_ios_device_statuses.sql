SELECT status, apple_device_id
FROM public.build_ios_devices
WHERE app_id = :appId
