UPDATE public.mcp_oauth_requests
SET status = 'denied'
WHERE id = :requestId
  AND status = 'pending'
RETURNING redirect_uri, state, issuer
