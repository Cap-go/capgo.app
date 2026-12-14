SELECT email, first_name, last_name, created_at
FROM public.users
WHERE id = :userId::uuid
