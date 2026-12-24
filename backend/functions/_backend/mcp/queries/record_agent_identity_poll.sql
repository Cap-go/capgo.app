WITH previous AS (
  SELECT id, last_polled_at
  FROM public.agent_identity_registrations
  WHERE claim_token_hash = :claimTokenHash
  FOR UPDATE
)
UPDATE public.agent_identity_registrations r
SET last_polled_at = now()
FROM previous
WHERE r.id = previous.id
RETURNING r.id,
  r.status,
  r.expires_at <= now() AS expired,
  (r.user_code_expires_at IS NULL OR r.user_code_expires_at <= now()) AS code_expired,
  (previous.last_polled_at IS NOT NULL AND previous.last_polled_at > now() - make_interval(secs => :pollIntervalSeconds)) AS polled_too_fast
