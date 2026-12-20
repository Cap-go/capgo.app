UPDATE public.build_requests
SET ai_analyzed = true
WHERE builder_job_id = :jobId AND app_id = :appId AND ai_analyzed = false
RETURNING builder_job_id
