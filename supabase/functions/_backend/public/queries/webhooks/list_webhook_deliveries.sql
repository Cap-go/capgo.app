SELECT *
FROM public.webhook_deliveries
WHERE webhook_id = :webhookId
ORDER BY created_at DESC
LIMIT :limit OFFSET :offset
