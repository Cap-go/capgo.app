UPDATE public.mcp_oauth_requests
SET refresh_token_hash = :refreshTokenHash,
    encrypted_refresh_token = :encryptedRefreshToken,
    apikey_lifetime_seconds = :apikeyLifetimeSeconds,
    refresh_expires_at = :apikeyExpiresAt::timestamptz + make_interval(secs => :graceSeconds),
    granted_key_hash = :grantedKeyHash
WHERE id = :id
  AND status = 'exchanged'
RETURNING id
