SELECT id
FROM public.tmp_users
WHERE invite_magic_string = :magicInviteString
FOR UPDATE
