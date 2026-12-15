SELECT count(*)::int AS count
FROM public.agent_identity_registrations
WHERE ip_hash = :ipHash
  AND created_at > now() - make_interval(secs => :windowSeconds)
