WITH target AS (
  SELECT id, encrypted_token, encrypted_private_key, apikey_id
  FROM public.agent_identity_registrations
  WHERE claim_token_hash = :claimTokenHash
    AND status = 'approved'
    AND expires_at > now()
  FOR UPDATE
)
UPDATE public.agent_identity_registrations r
SET status = 'exchanged',
    exchanged_at = now(),
    encrypted_token = NULL,
    encrypted_private_key = '',
    login_hint = ''
FROM target
WHERE r.id = target.id
RETURNING r.id,
  target.encrypted_token,
  target.encrypted_private_key,
  (SELECT a.expires_at FROM public.apikeys a WHERE a.id = target.apikey_id) AS apikey_expires_at
