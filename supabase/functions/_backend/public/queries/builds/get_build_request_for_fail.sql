SELECT status, platform, build_mode, owner_org, requested_by
FROM public.build_requests
WHERE builder_job_id = :jobId AND app_id = :appId
LIMIT 2
