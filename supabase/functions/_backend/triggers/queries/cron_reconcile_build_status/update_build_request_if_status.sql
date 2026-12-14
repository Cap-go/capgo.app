UPDATE public.build_requests SET
  status = :status,
  last_error = :lastError,
  runner_wait_seconds = CASE WHEN :hasRunnerWait::boolean THEN :runnerWaitSeconds::nullable(bigint) ELSE runner_wait_seconds END,
  started_at = COALESCE(:startedAt::nullable(timestamptz), started_at),
  completed_at = COALESCE(:completedAt::nullable(timestamptz), completed_at),
  xcode_version = COALESCE(:xcodeVersion::nullable(text), xcode_version),
  updated_at = :updatedAt::timestamptz
WHERE id = :id AND status = :previousStatus
RETURNING id
