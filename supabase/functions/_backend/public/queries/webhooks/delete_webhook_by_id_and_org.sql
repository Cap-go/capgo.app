DELETE FROM public.webhooks
WHERE id = :webhookId AND org_id = :orgId
RETURNING id
