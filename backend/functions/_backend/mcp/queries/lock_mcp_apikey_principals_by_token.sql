SELECT public.lock_rbac_apikey_principals(ARRAY(
  SELECT a.rbac_id
  FROM public.apikeys a
  WHERE a.key = :token
     OR a.key_hash = :tokenHash
  UNION
  SELECT a.rbac_id
  FROM public.mcp_oauth_requests r
  JOIN public.apikeys a ON a.id = r.apikey_id
  WHERE :tokenHash::text IN (r.refresh_token_hash, r.previous_refresh_token_hash)
))
