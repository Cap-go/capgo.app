SELECT rbac_id
FROM public.apikeys
WHERE user_id = :userId::uuid AND id = :id::bigint
