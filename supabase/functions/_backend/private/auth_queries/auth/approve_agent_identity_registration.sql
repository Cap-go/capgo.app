UPDATE public.agent_identity_registrations
SET status = 'approved',
    approved_at = now(),
    user_id = :userId,
    apikey_id = :apikeyId,
    encrypted_token = :encryptedToken,
    claim_attempt_token_hash = NULL,
    user_code_hash = NULL
WHERE id = :registrationId
