SELECT id, org_id, name, url, enabled, events, mcp_event, mcp_arguments, expires_at, mcp_verified_at, created_at, updated_at, created_by
FROM public.webhooks
WHERE org_id = :orgId AND source = 'mcp'
ORDER BY created_at DESC
