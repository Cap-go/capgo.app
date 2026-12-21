UPDATE public.users
SET created_via_invite = false
WHERE public.users.id = :userId::uuid
  AND public.users.created_via_invite IS TRUE