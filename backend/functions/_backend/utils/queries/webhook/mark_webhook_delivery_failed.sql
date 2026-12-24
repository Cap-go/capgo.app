UPDATE public.webhook_deliveries
SET status = 'failed',
    next_retry_at = NULL
WHERE id = :deliveryId
