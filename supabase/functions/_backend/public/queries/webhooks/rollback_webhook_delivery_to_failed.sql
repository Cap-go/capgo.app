UPDATE public.webhook_deliveries
SET status = 'failed',
    attempt_count = :attemptCount,
    response_status = :responseStatus::nullable(int4),
    response_body = :responseBody::nullable(text),
    completed_at = :completedAt::nullable(timestamptz),
    duration_ms = :durationMs::nullable(int4),
    next_retry_at = :nextRetryAt::nullable(timestamptz)
WHERE id = :deliveryId AND org_id = :orgId AND status = 'pending'
