SELECT users.email
FROM public.users
WHERE users.id = ANY(:userIds::uuid[])
