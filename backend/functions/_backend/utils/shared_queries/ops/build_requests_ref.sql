SELECT id, app_id, owner_org, requested_by, platform, build_mode, status, builder_job_id, queue_priority,
  uses_stored_credentials, upload_session_key, upload_path, upload_expires_at, runner_wait_seconds, ai_analyzed,
  ios_dependency_manager, xcode_version, is_trial, created_at, updated_at, started_at, completed_at
FROM public.build_requests
