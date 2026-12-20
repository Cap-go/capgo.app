UPDATE public.mcp_oauth_requests r
SET status = 'exchanged',
    exchanged_at = now()
WHERE r.code_hash = :codeHash
  AND r.status = 'approved'
  AND r.code_expires_at > now()
RETURNING r.id, r.user_id, r.client_id, r.redirect_uri, r.code_challenge, r.encrypted_token, r.scope,
  (SELECT a.created_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_created_at,
  (SELECT a.expires_at FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_expires_at,
  (SELECT a.rbac_id FROM public.apikeys a WHERE a.id = r.apikey_id) AS apikey_rbac_id
