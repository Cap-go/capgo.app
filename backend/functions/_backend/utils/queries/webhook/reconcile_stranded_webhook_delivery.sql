UPDATE public.webhook_deliveries
SET status = 'failed',
    completed_at = now(),
    next_retry_at = NULL
WHERE id = :deliveryId
  AND status = 'pending'
  AND attempt_count >= :effectiveMaxAttempts
RETURNING id
