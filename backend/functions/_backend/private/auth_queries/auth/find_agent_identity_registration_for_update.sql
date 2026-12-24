SELECT id, login_hint, status, public_key, user_code_hash, user_code_attempts, code_verified_by, expires_at,
  (status = 'pending' AND expires_at > now() AND user_code_expires_at > now()) AS usable
FROM public.agent_identity_registrations
WHERE claim_attempt_token_hash = :claimAttemptTokenHash
FOR UPDATE
