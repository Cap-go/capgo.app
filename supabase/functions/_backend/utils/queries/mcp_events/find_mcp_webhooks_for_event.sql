SELECT *
FROM public.webhooks
WHERE org_id = :orgId
  AND source = 'mcp'
  AND enabled = true
  AND mcp_event = :eventName
  AND (expires_at IS NULL OR expires_at > now())
