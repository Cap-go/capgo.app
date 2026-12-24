DELETE FROM public.role_bindings
WHERE role_bindings.principal_type = 'group'
  AND role_bindings.principal_id = :groupId
