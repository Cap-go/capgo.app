SELECT *
FROM public.get_invite_by_magic_lookup(lookup => :magicInviteString)
LIMIT 1
