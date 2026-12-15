UPDATE public.build_requests
SET status = :startedStatus, updated_at = :updatedAt::timestamptz
WHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus
RETURNING id
