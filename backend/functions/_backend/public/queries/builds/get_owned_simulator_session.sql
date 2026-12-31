SELECT id, app_id, platform, status, url, emulator_id, started_at, device_stopped_at, requested_by, max_duration_minutes, trial_build_request_id
FROM public.simulator_sessions
WHERE id = :sessionId::uuid AND owner_org = :orgId AND app_id = :appId
