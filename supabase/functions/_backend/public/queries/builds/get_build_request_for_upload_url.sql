SELECT app_id, status, upload_expires_at, uses_stored_credentials
FROM public.build_requests
WHERE builder_job_id = :jobId AND app_id = :appId
LIMIT 2
