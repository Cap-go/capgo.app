SELECT email
FROM public.users
WHERE id = :userId::uuid
LIMIT 1
