UPDATE public.webhook_deliveries
SET attempt_count = attempt_count + 1
WHERE id = :deliveryId
  AND status <> 'success'
RETURNING attempt_count
