SELECT count(*)::int AS count
FROM public.webhook_deliveries
WHERE webhook_id = :webhookId AND status = :status
