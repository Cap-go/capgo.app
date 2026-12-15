SELECT id, org_id, source
FROM public.webhooks
WHERE id = :webhookId
