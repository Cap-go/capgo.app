SELECT count(*)::int AS count
FROM public.mcp_oauth_requests
WHERE ip_hash = :ipHash
  AND created_at > now() - make_interval(secs => :windowSeconds)
