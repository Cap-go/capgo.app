UPDATE public.build_ios_devices
SET status = 'failed', last_error = :lastError, updated_at = now()
WHERE app_id = :appId AND udid = :udid AND status <> 'registered'
