INSERT INTO public.build_requests (
  app_id, owner_org, requested_by, platform, build_mode, build_config, ios_dependency_manager,
  status, builder_job_id, upload_session_key, upload_path, upload_url, upload_expires_at, uses_stored_credentials, queue_priority
)
VALUES (
  :appId, :ownerOrg, :requestedBy, :platform, :buildMode, :buildConfig::nullable(jsonb), :iosDependencyManager::nullable(text),
  'pending', :builderJobId, :uploadSessionKey, :uploadPath, :uploadUrl, :uploadExpiresAt::timestamptz, :usesStoredCredentials, :queuePriority
)
RETURNING id, status
