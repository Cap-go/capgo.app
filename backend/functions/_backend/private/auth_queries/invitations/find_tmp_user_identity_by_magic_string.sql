SELECT future_uuid, email, org_id
FROM public.tmp_users
WHERE invite_magic_string = :magicInviteString
LIMIT 1
