UPDATE public.build_requests
SET status = 'cancelled', updated_at = :updatedAt::timestamptz
WHERE builder_job_id = :jobId AND app_id = :appId AND NOT (status = ANY(:terminalStatuses::text[]))
