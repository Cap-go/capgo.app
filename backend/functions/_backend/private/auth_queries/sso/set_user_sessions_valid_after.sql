INSERT INTO public.user_security (user_id, sessions_valid_after)
VALUES (:userId, clock_timestamp())
ON CONFLICT (user_id) DO UPDATE
SET sessions_valid_after = EXCLUDED.sessions_valid_after,
    updated_at = now()
