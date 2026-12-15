SELECT email
FROM public.users
WHERE id = :userId
LIMIT 1
