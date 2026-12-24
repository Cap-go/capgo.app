WITH input AS (
  SELECT :eventName::text AS event_name
)
INSERT INTO public.webhooks (
  org_id, name, url, secret, enabled, events, delivery_version, created_by,
  source, expires_at, mcp_event, mcp_arguments, mcp_verified_at
)
SELECT
  :orgId,
  :name,
  :url,
  :secret,
  true,
  ARRAY[input.event_name]::text[],
  'standard',
  :createdBy,
  'mcp',
  :expiresAt::timestamptz,
  input.event_name,
  :mcpArguments::jsonb,
  NULL
FROM input
RETURNING id, xmin::text AS revision
