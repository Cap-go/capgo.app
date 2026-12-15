SELECT udid, name, product, os_version, status, last_error, created_at
FROM public.build_ios_devices
WHERE app_id = :appId
ORDER BY created_at
