UPDATE public.webhooks
SET enabled = false
WHERE id = :webhookId
