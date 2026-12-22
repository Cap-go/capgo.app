SELECT id
FROM public.users
WHERE id = :userId
FOR UPDATE
