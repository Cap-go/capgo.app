UPDATE public.build_requests
SET status = :effectiveStatus,
    last_error = :effectiveError::nullable(text),
    runner_wait_seconds = :runnerWaitSeconds,
    started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),
    completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),
    xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),
    updated_at = :updatedAt::timestamptz
WHERE builder_job_id = :jobId AND app_id = :appId AND status = :previousStatus
RETURNING id
