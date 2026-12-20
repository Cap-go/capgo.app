INSERT INTO public.mcp_oauth_clients (client_id, client_name, client_uri, logo_uri, redirect_uris, ip_hash)
VALUES (:clientId, :clientName, :clientUri, :logoUri, :redirectUris::text[], :ipHash)
RETURNING created_at
