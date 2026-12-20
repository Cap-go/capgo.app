SELECT idx, allowed
FROM public.rbac_check_permissions(:payload::jsonb)
