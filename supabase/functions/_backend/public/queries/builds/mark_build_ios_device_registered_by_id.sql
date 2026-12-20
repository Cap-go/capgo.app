UPDATE public.build_ios_devices
SET status = 'registered', apple_device_id = :appleDeviceId, last_error = NULL, updated_at = now()
WHERE id = :id
