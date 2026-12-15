SELECT users.email
FROM public.users
WHERE users.id = :userId::uuid
LIMIT 1
