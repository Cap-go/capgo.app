DELETE FROM public.apikeys a
WHERE (a.key = :token OR a.key_hash = :tokenHash)
  AND (
    EXISTS (SELECT 1 FROM public.mcp_oauth_requests r WHERE r.apikey_id = a.id)
    OR EXISTS (SELECT 1 FROM public.agent_identity_registrations g WHERE g.apikey_id = a.id)
  )
