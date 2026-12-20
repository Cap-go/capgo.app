UPDATE public.mcp_oauth_requests
SET refresh_token_hash = :nextRefreshTokenHash,
    encrypted_refresh_token = :encryptedRefreshToken,
    refreshed_at = now(),
    refresh_expires_at = :apikeyExpiresAt::timestamptz + make_interval(secs => :graceSeconds),
    previous_refresh_token_hash = :previousRefreshTokenHash
WHERE id = :id
