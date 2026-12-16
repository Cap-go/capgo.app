UPDATE public.agent_identity_registrations
SET ip_hash = NULL
WHERE ip_hash IS NOT NULL
  AND created_at < now() - interval '1 day'
