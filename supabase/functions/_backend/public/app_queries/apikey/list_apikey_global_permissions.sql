SELECT apikey_rbac_id::text AS apikey_rbac_id, permission_key
FROM public.apikey_global_permissions
WHERE apikey_rbac_id = ANY(:rbacIds::uuid[])
