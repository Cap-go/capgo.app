UPDATE public.webhook_deliveries
SET attempt_count = :attemptCount
WHERE id = :deliveryId
