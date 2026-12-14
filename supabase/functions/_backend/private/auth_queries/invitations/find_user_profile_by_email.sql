SELECT id, email, first_name, last_name
FROM public.users
WHERE email = :email
LIMIT 1
