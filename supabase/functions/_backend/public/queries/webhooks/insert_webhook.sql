INSERT INTO public.webhooks (org_id, name, url, events, enabled, delivery_version, created_by)
VALUES (:orgId, :name, :url, :events::text[], :enabled, :deliveryVersion, :createdBy)
RETURNING id, org_id, name, url, enabled, events, delivery_version, created_at, updated_at, created_by, source, expires_at, mcp_event, mcp_arguments, mcp_verified_at, secret
