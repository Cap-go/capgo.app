UPDATE public.webhook_deliveries
SET status = :status,
    response_status = :responseStatus::nullable(int4),
    response_body = :responseBody::nullable(text),
    completed_at = :completedAt::timestamptz,
    duration_ms = :durationMs,
    next_retry_at = CASE
      WHEN :retryDelaySeconds::nullable(int4) IS NULL THEN NULL
      ELSE now() + make_interval(secs => :retryDelaySeconds::nullable(int4))
    END
WHERE id = :deliveryId
  AND status = 'pending'
  AND attempt_count = :attemptCount
  AND completed_at IS NULL
RETURNING id, next_retry_at
