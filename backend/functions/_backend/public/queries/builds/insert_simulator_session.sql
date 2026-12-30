INSERT INTO public.simulator_sessions (
  owner_org, app_id, platform, name, status, requested_by, max_duration_minutes, trial_build_request_id
)
VALUES (
  :orgId, :appId, :platform, :name::nullable(text), 'starting', :userId,
  :maxDurationMinutes::int,
  :trialBuildRequestId::nullable(uuid)
)
RETURNING id
