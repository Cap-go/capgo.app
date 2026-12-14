INSERT INTO public.agent_identity_registrations
  (login_hint, claim_token_hash, public_key, encrypted_private_key, claim_attempt_token_hash, user_code_hash,
   user_code_expires_at, ip_hash, expires_at)
VALUES (
  :loginHint,
  :claimTokenHash,
  :publicKey,
  :encryptedPrivateKey,
  :claimAttemptTokenHash,
  :userCodeHash,
  now() + make_interval(secs => :userCodeTtlSeconds),
  :ipHash,
  now() + make_interval(secs => :registrationTtlSeconds)
)
RETURNING id, expires_at
