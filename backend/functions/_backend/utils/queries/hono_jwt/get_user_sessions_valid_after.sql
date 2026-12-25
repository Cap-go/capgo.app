SELECT floor(extract(epoch FROM sessions_valid_after))::float8 AS valid_after
FROM public.user_security
WHERE user_id = :userId
