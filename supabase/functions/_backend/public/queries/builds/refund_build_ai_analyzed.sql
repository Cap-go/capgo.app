UPDATE public.build_requests
SET ai_analyzed = false
WHERE builder_job_id = :jobId AND app_id = :appId
RETURNING builder_job_id
