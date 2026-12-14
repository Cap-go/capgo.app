SELECT id
FROM public.users
WHERE email = :email
LIMIT 2
