-- The attempts and the success of an app id are read across orgs: an app deleted in one org
-- and recreated under the same id in another one gets no new trial.
WITH eligibility AS (
  SELECT
    EXISTS (
      SELECT 1 FROM public.build_requests
      WHERE app_id = :appId AND platform = :platform AND is_trial AND status IN ('succeeded', 'released', 'completed')
    ) OR EXISTS (
      SELECT 1 FROM public.build_trial_attempts
      WHERE app_id = :appId AND platform = :platform AND succeeded
    ) AS succeeded,
    COALESCE((
      SELECT sum(attempts)::int FROM public.build_trial_attempts
      WHERE app_id = :appId AND platform = :platform
    ), 0) AS attempts,
    (
      SELECT count(DISTINCT app_id)::int FROM public.build_trial_attempts
      WHERE owner_org = :ownerOrg AND app_id <> :appId
    ) AS other_trial_apps,
    (
      SELECT count(DISTINCT app_id)::int FROM public.build_trial_attempts
      WHERE user_id = :requestedBy AND app_id <> :appId
    ) AS user_other_trial_apps
),
inserted AS (
  INSERT INTO public.build_requests (
    app_id, owner_org, requested_by, platform, build_mode, build_config, ios_dependency_manager,
    status, builder_job_id, upload_session_key, upload_path, upload_url, upload_expires_at, uses_stored_credentials, queue_priority,
    is_trial
  )
  SELECT
    :appId, :ownerOrg, :requestedBy, :platform, :buildMode, :buildConfig::nullable(jsonb), :iosDependencyManager::nullable(text),
    'pending', :builderJobId, :uploadSessionKey, :uploadPath, :uploadUrl, :uploadExpiresAt::timestamptz, false, :queuePriority,
    true
  FROM eligibility
  WHERE NOT succeeded AND attempts < :maxAttempts
    AND other_trial_apps < :maxOrgApps AND user_other_trial_apps < :maxUserApps
  ON CONFLICT DO NOTHING
  RETURNING id, status
),
counted AS (
  INSERT INTO public.build_trial_attempts (owner_org, app_id, platform, user_id, attempts)
  SELECT :ownerOrg, :appId, :platform, :requestedBy, 1 FROM inserted
  ON CONFLICT (owner_org, app_id, platform, user_id)
  DO UPDATE SET attempts = build_trial_attempts.attempts + 1, updated_at = now()
)
SELECT
  eligibility.succeeded, eligibility.attempts, eligibility.other_trial_apps, eligibility.user_other_trial_apps,
  inserted.id, inserted.status
FROM eligibility
LEFT JOIN inserted ON true
