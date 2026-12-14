SELECT count(*)::int AS count
FROM public.users
WHERE email = :email
