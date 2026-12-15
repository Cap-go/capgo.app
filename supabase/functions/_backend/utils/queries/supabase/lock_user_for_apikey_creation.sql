SELECT id
FROM public.users
WHERE id = :userId::uuid
FOR UPDATE
