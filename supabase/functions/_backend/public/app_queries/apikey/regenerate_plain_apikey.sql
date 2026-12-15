UPDATE public.apikeys
SET key = 'capgo_' || pg_catalog.gen_random_uuid()::text, key_hash = NULL
WHERE id = :apikeyId::bigint AND user_id = :userId::uuid
RETURNING *
