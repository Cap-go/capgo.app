SELECT client_id, client_name, client_uri, logo_uri, redirect_uris
FROM public.mcp_oauth_clients
WHERE client_id = :clientId
