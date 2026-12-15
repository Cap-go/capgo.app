SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id
FROM public.apikeys
WHERE user_id = :userId::uuid
LIMIT 1000
