SELECT id, emulator_id, started_at, created_at, max_duration_minutes
FROM public.simulator_sessions
WHERE owner_org = :orgId
  AND status IN ('new', 'queued', 'starting', 'in-progress')
  AND emulator_id IS NOT NULL
  AND device_stopped_at IS NULL
