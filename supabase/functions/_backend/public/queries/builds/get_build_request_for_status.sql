SELECT app_id, owner_org, requested_by, platform, status, build_mode, queue_priority, created_at
FROM public.build_requests
WHERE builder_job_id = :jobId
LIMIT 2
