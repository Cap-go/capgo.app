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
      AND d.attempt_count >= :effectiveMaxAttempts
      AND d.next_retry_at IS NOT NULL
      AND d.next_retry_at > now(),
    false
  ) AS in_flight_exhausted
FROM public.webhook_deliveries AS d
WHERE d.id = :deliveryId
LIMIT 1
