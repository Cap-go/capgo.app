UPDATE public.agent_identity_registrations
SET claim_attempt_token_hash = :claimAttemptTokenHash,
    user_code_hash = :userCodeHash,
    user_code_attempts = 0,
    code_verified_by = NULL,
    user_code_expires_at = now() + make_interval(secs => :userCodeTtlSeconds)
WHERE id = :id
  AND status = 'pending'
  AND expires_at > now()
RETURNING expires_at
