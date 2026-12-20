DELETE FROM public.build_ios_devices
WHERE app_id = :appId AND upper(udid) = :udid
RETURNING udid
