SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id
FROM public.role_bindings
WHERE role_bindings.principal_type = 'user'
  AND role_bindings.principal_id = :targetUserId
  AND role_bindings.scope_type = 'org'
  AND role_bindings.org_id = :orgId
  AND role_bindings.app_id IS NULL
  AND role_bindings.channel_id IS NULL
LIMIT 1
