UPDATE public.webhook_deliveries
SET attempt_count = 1
WHERE id = :deliveryId
