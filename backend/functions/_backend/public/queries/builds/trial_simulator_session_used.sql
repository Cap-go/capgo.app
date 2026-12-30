SELECT EXISTS (
  SELECT 1 FROM public.simulator_sessions
  WHERE trial_build_request_id = :trialBuildRequestId::uuid AND status <> 'errored'
) AS used
