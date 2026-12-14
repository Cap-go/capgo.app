SELECT app_id, status, owner_org
FROM public.build_requests
WHERE builder_job_id = :jobId AND app_id = :appId
LIMIT 2
