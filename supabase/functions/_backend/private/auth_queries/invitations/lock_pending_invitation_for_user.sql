-- Rollback locks the invite row for this user even when cancelled, so a race
-- with cancellation still allows cleaning up a partially created account.
SELECT future_uuid
FROM public.tmp_users
WHERE invite_magic_string = :magicInviteString
  AND future_uuid = :userId
FOR UPDATE
