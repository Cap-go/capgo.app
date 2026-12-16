SELECT public.apikey_has_global_permission(:apikey::text, public.rbac_perm_org_create()) AS allowed
