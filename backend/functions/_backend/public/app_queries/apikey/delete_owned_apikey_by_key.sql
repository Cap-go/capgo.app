DELETE FROM public.apikeys
WHERE user_id = :userId::uuid AND key = :key AND rbac_id = :rbacId::uuid
RETURNING id
