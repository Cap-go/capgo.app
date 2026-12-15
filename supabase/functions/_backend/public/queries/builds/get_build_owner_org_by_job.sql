SELECT owner_org
FROM public.build_requests
WHERE app_id = :appId AND builder_job_id = :jobId
ORDER BY created_at DESC
LIMIT 1
