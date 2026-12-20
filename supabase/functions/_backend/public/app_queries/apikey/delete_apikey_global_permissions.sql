DELETE FROM public.apikey_global_permissions
WHERE apikey_rbac_id = :apikeyRbacId::uuid
