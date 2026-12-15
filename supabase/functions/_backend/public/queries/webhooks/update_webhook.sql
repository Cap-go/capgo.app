UPDATE public.webhooks
SET name = COALESCE(:name::nullable(text), name),
    url = COALESCE(:url::nullable(text), url),
    events = COALESCE(:events::nullable(text[]), events),
    enabled = COALESCE(:enabled::nullable(bool), enabled),
    delivery_version = COALESCE(:deliveryVersion::nullable(text), delivery_version)
WHERE id = :webhookId
RETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at
