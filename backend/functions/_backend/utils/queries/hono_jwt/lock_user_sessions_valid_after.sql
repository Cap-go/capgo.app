-- Locks the row, created when missing, so that a session reset running at the
-- same time is ordered with the calling transaction. The returned value is the
-- latest committed one.
INSERT INTO public.user_security (user_id)
VALUES (:userId)
ON CONFLICT (user_id) DO UPDATE
SET user_id = EXCLUDED.user_id
RETURNING floor(extract(epoch FROM sessions_valid_after))::float8 AS valid_after
