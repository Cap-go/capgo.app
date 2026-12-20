SELECT *
FROM public.webhook_deliveries
WHERE webhook_id = :webhookId AND status = :status
ORDER BY created_at DESC
LIMIT :limit OFFSET :offset
