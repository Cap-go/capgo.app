DELETE FROM public.webhooks
WHERE id = :id AND org_id = :orgId AND source = 'mcp'
RETURNING id
