UPDATE public.mcp_oauth_clients
SET last_used_at = now()
WHERE client_id = :clientId
