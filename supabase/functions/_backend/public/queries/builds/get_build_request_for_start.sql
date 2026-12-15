SELECT id, app_id, owner_org, requested_by, status, platform, build_mode, uses_stored_credentials
FROM public.build_requests
WHERE builder_job_id = :jobId AND app_id = :appId
LIMIT 2
