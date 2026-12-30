WITH reconciled AS (
  UPDATE public.webhook_deliveries
  SET status = 'failed',
      completed_at = now(),
      next_retry_at = NULL
  WHERE id = :deliveryId
    AND status = 'pending'
    AND attempt_count >= :effectiveMaxAttempts
    AND (next_retry_at IS NULL OR next_retry_at <= now())
  RETURNING id
)
SELECT
  EXISTS(SELECT 1 FROM reconciled) AS reconciled,
  COALESCE(
    d.status = 'pending'
      AND d.completed_at IS NULL
      AND (
        (d.next_retry_at IS NOT NULL AND d.next_retry_at > now())
        OR d.attempt_count < :effectiveMaxAttempts
      ),
    false
  ) AS in_flight,
  COALESCE(
    d.status = 'pending'
      AND d.completed_at IS NOT NULL
      AND d.next_retry_at IS NOT NULL
      AND d.next_retry_at > now(),
    false
  ) AS retry_scheduled
FROM public.webhook_deliveries AS d
WHERE d.id = :deliveryId
LIMIT 1
