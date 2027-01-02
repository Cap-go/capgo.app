SELECT rbac_id
FROM public.apikeys
WHERE user_id = :userId::uuid AND key = :key
LIMIT 1
