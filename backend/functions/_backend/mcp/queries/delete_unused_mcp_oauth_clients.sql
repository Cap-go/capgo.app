DELETE FROM public.mcp_oauth_clients
WHERE last_used_at IS NULL
  AND created_at < now() - interval '7 days'
