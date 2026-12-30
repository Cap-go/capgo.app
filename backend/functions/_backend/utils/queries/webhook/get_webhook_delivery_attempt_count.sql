SELECT attempt_count
FROM public.webhook_deliveries
WHERE id = :deliveryId
LIMIT 1
