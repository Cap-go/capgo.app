UPDATE public.agent_identity_registrations
SET status = 'denied',
    claim_attempt_token_hash = NULL,
    user_code_hash = NULL
WHERE id = :registrationId
