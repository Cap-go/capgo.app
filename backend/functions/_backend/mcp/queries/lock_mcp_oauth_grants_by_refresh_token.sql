SELECT r.apikey_id, r.granted_key_hash, a.key, a.key_hash
FROM public.mcp_oauth_requests r
JOIN public.apikeys a ON a.id = r.apikey_id
WHERE :tokenHash::text IN (r.refresh_token_hash, r.previous_refresh_token_hash)
FOR UPDATE OF r, a
