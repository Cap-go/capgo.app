SELECT id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at
FROM public.webhooks
WHERE org_id = :orgId
ORDER BY created_at DESC
LIMIT :limit OFFSET :offset
