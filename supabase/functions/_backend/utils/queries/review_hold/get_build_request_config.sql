SELECT build_config
FROM public.build_requests
WHERE builder_job_id = :jobId AND app_id = :appId
LIMIT 1
