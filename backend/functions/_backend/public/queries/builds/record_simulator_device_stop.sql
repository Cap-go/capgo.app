UPDATE public.simulator_sessions
SET device_stopped_at = COALESCE(device_stopped_at, :stoppedAt::timestamptz),
    updated_at = now()
WHERE id = :id::uuid
RETURNING device_stopped_at
