INSERT INTO public.mcp_oauth_requests (client_id, client_name, redirect_uri, state, scope, resource, code_challenge, issuer, ip_hash, expires_at)
VALUES (:clientId, :clientName, :redirectUri, :state, :scope, :resource, :codeChallenge, :issuer, :ipHash, now() + make_interval(secs => :ttlSeconds))
RETURNING id
