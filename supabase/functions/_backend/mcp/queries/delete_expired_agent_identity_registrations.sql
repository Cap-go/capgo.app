DELETE FROM public.agent_identity_registrations
WHERE status <> 'exchanged'
  AND expires_at < now() - interval '1 day'
