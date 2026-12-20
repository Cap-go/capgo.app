UPDATE public.agent_identity_registrations
SET user_code_attempts = user_code_attempts + 1
WHERE id = :registrationId
