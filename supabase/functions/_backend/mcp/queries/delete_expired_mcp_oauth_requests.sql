DELETE FROM public.mcp_oauth_requests
WHERE status <> 'exchanged'
  AND expires_at < now() - interval '1 day'
