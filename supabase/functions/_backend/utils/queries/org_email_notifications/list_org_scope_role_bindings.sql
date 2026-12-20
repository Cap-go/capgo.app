SELECT
  role_bindings.principal_id,
  role_bindings.expires_at
FROM public.role_bindings
INNER JOIN public.roles ON role_bindings.role_id = roles.id
WHERE role_bindings.org_id = :orgId
  AND role_bindings.principal_type = :principalType
  AND role_bindings.scope_type = 'org'
  AND (:includeAllRoles::boolean OR roles.name = ANY(:adminRoleNames::text[]))
