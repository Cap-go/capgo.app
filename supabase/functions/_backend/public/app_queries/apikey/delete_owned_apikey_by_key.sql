DELETE FROM public.apikeys
WHERE user_id = :userId::uuid AND key = :key
RETURNING id
