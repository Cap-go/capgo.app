SELECT future_uuid
FROM public.tmp_users
WHERE invite_magic_string = :magicInviteString
  AND future_uuid = :userId
  AND cancelled_at IS NULL
FOR UPDATE
