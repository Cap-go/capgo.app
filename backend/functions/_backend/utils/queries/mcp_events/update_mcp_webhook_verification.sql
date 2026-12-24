UPDATE public.webhooks
SET mcp_verified_at = :verifiedAt::nullable(timestamptz)
WHERE id = :id
  AND secret = :secret
  AND xmin::text = :revision
RETURNING id
