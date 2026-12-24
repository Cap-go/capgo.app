UPDATE public.webhook_deliveries
SET next_retry_at = :nextRetryAt::timestamptz,
    status = 'pending'
WHERE id = :deliveryId
