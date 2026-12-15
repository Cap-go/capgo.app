DELETE FROM public.role_bindings
WHERE principal_type = :principalType
  AND principal_id = :principalId
