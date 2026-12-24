UPDATE public.build_ios_devices
SET status = 'failed', last_error = :lastError, updated_at = now()
WHERE id = :id
