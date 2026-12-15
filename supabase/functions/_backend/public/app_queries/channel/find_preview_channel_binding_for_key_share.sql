SELECT child_binding.id
FROM public.role_bindings AS child_binding
INNER JOIN public.roles AS child_role
  ON child_role.id = child_binding.role_id
  AND child_role.scope_type = child_binding.scope_type
INNER JOIN public.role_bindings AS parent_binding
  ON parent_binding.id = child_binding.parent_binding_id
INNER JOIN public.roles AS parent_role
  ON parent_role.id = parent_binding.role_id
  AND parent_role.scope_type = parent_binding.scope_type
WHERE child_binding.principal_type = public.rbac_principal_apikey()
  AND child_binding.principal_id = :apikeyRbacId::uuid
  AND child_binding.scope_type = public.rbac_scope_channel()
  AND child_binding.org_id = :ownerOrg::uuid
  AND child_binding.channel_id = :channelRbacId::uuid
  AND child_binding.is_direct IS FALSE
  AND child_role.name = 'channel_preview'
  AND parent_binding.principal_type = child_binding.principal_type
  AND parent_binding.principal_id = child_binding.principal_id
  AND parent_binding.scope_type = public.rbac_scope_app()
  AND parent_binding.org_id = child_binding.org_id
  AND parent_binding.app_id = child_binding.app_id
  AND parent_role.name = 'app_preview'
  AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.now())
LIMIT 1
FOR KEY SHARE OF child_binding, parent_binding
