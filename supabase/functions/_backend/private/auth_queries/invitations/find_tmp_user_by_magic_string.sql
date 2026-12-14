SELECT *
FROM public.tmp_users
WHERE invite_magic_string = :magicInviteString
LIMIT 1
