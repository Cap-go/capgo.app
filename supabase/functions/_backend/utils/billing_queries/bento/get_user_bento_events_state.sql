SELECT email, onboarding
FROM public.users
WHERE id = :userId::uuid
