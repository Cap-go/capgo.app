UPDATE public.mcp_oauth_requests
SET status = 'approved',
    user_id = :userId,
    apikey_id = :apikeyId,
    code_hash = :codeHash,
    encrypted_token = :encryptedToken,
    code_expires_at = now() + make_interval(secs => :codeTtlSeconds)
WHERE id = :requestId
  AND status = 'pending'
  AND expires_at > now()
RETURNING redirect_uri, state, client_id, issuer
