SELECT r.id, r.client_id, r.scope, r.apikey_id, r.encrypted_refresh_token, r.apikey_lifetime_seconds, a.key, a.key_hash
FROM public.mcp_oauth_requests r
JOIN public.apikeys a ON a.id = r.apikey_id
WHERE r.refresh_token_hash = :refreshTokenHash
  AND r.refresh_expires_at > now()
  AND r.encrypted_refresh_token IS NOT NULL
  AND a.expires_at IS NOT NULL
  AND a.expires_at + make_interval(secs => :graceSeconds) > now()
FOR UPDATE OF r, a
