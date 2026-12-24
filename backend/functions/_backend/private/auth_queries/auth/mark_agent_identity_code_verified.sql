UPDATE public.agent_identity_registrations
SET code_verified_by = :userId
WHERE id = :registrationId
