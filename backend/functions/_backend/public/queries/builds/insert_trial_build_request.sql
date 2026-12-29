WITH eligibility AS (
  SELECT
    EXISTS (
      SELECT 1 FROM public.app_versions
      WHERE app_id = :appId AND deleted = false AND deleted_at IS NULL
        AND storage_provider IS DISTINCT FROM 'r2-direct'
        AND name IS DISTINCT FROM 'builtin' AND name IS DISTINCT FROM 'unknown'
    ) AS has_bundle,
    EXISTS (
      SELECT 1 FROM public.build_requests
      WHERE app_id = :appId AND platform = :platform AND is_trial AND status IN ('succeeded', 'released', 'completed')
    ) AS succeeded,
    COALESCE((
      SELECT attempts FROM public.build_trial_attempts
      WHERE owner_org = :ownerOrg AND app_id = :appId AND platform = :platform
    ), 0) AS attempts,
    (
      SELECT count(DISTINCT app_id)::int FROM public.build_trial_attempts
      WHERE owner_org = :ownerOrg AND app_id <> :appId
    ) AS other_trial_apps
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
  WHERE has_bundle AND NOT succeeded AND attempts < :maxAttempts AND other_trial_apps < :maxOrgApps
  ON CONFLICT DO NOTHING
  RETURNING id, status
),
counted AS (
  INSERT INTO public.build_trial_attempts (owner_org, app_id, platform, attempts)
  SELECT :ownerOrg, :appId, :platform, 1 FROM inserted
  ON CONFLICT (owner_org, app_id, platform)
  DO UPDATE SET attempts = build_trial_attempts.attempts + 1, updated_at = now()
)
SELECT eligibility.has_bundle, eligibility.succeeded, eligibility.attempts, eligibility.other_trial_apps, inserted.id, inserted.status
FROM eligibility
LEFT JOIN inserted ON true
