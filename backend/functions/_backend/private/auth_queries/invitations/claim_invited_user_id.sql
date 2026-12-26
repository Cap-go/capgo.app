WITH claimed AS (
  SELECT id, future_uuid
  FROM public.tmp_users
  WHERE invite_magic_string = :magicInviteString
    AND cancelled_at IS NULL
  LIMIT 1
  FOR UPDATE
)
UPDATE public.tmp_users
SET future_uuid = gen_random_uuid()
FROM claimed
WHERE tmp_users.id = claimed.id
RETURNING claimed.future_uuid AS user_id
