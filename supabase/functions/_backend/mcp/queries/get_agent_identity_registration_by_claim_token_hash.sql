SELECT id, status, login_hint, COALESCE(expires_at <= now(), true) AS expired
FROM public.agent_identity_registrations
WHERE claim_token_hash = :claimTokenHash
