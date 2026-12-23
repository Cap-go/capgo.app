SELECT apikeys.user_id
FROM public.apikeys
WHERE apikeys.rbac_id = :rbacId
LIMIT 1
