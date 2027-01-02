SELECT public.lock_rbac_apikey_principals(ARRAY(
  SELECT a.rbac_id
  FROM public.agent_identity_registrations g
  JOIN public.apikeys a ON a.id = g.apikey_id
  WHERE g.status = 'approved'
    AND g.expires_at < now() - interval '1 day'
))
