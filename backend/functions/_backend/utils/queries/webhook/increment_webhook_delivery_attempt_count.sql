UPDATE public.webhook_deliveries
SET attempt_count = attempt_count + 1,
    completed_at = NULL,
    next_retry_at = now() + make_interval(secs => :claimLeaseSeconds::integer)
WHERE id = :deliveryId
  AND status = 'pending'
  AND attempt_count < LEAST(COALESCE(max_attempts, 5), 5)
RETURNING attempt_count
