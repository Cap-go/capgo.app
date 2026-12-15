SELECT r.id
FROM public.mcp_oauth_requests r
JOIN public.apikeys a ON a.id = r.apikey_id
WHERE a.key = :token
   OR a.key_hash = :tokenHash
FOR UPDATE OF r, a
