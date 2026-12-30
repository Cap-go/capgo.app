UPDATE public.webhook_deliveries
SET status = 'failed', completed_at = now(), next_retry_at = NULL,
    duration_ms = NULL, response_status = NULL, response_body = NULL, response_headers = NULL
WHERE id = :deliveryId
  AND webhook_id = :webhookId
  AND status = 'pending'
  AND attempt_count = :attemptCount
  AND completed_at IS NULL
  AND next_retry_at = :leaseDeadline::text::timestamptz
  AND next_retry_at <= now()
RETURNING attempt_count
