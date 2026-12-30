INSERT INTO public.simulator_sessions (
  owner_org, app_id, platform, name, status, requested_by, max_duration_minutes, trial_build_request_id
)
VALUES (
  :orgId, :appId, :platform, :name::nullable(text), 'starting', :userId,
  CASE WHEN :trialBuildRequestId::nullable(uuid) IS NULL THEN 40 ELSE 15 END,
  :trialBuildRequestId::nullable(uuid)
)
RETURNING id
