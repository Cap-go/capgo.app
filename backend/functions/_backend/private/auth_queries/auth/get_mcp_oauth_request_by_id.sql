SELECT id, client_id, client_name, redirect_uri, state, scope, status, expires_at
FROM public.mcp_oauth_requests
WHERE id = :requestId
