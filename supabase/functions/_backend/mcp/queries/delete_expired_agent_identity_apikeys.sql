DELETE FROM public.apikeys
WHERE id IN (
  SELECT apikey_id
  FROM public.agent_identity_registrations
  WHERE status = 'approved'
    AND apikey_id IS NOT NULL
    AND expires_at < now() - interval '1 day'
)
