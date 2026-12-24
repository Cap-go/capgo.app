SELECT count(*)::int AS count
FROM public.apikeys
WHERE user_id = :userId::uuid
