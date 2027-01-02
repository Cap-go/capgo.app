DELETE FROM public.apikeys
WHERE user_id = :userId::uuid AND id = :id::bigint AND rbac_id = :rbacId::uuid
RETURNING id
