UPDATE public.role_bindings AS rb
SET role_id = :roleId::uuid
FROM public.roles AS bound_role
WHERE rb.id = :bindingId::uuid
  AND rb.org_id IS NOT DISTINCT FROM :orgId::nullable(uuid)
  AND rb.app_id IS NOT DISTINCT FROM :appId::nullable(uuid)
  AND rb.bundle_id IS NOT DISTINCT FROM :bundleId::nullable(bigint)
  AND rb.channel_id IS NOT DISTINCT FROM :channelId::nullable(uuid)
  AND rb.scope_type = :scopeType::text
  AND rb.principal_type = :principalType::text
  AND rb.principal_id = :principalId::uuid
  AND rb.role_id = bound_role.id
  AND bound_role.priority_rank <= :callerMaxRank::integer
RETURNING rb.id, rb.principal_type, rb.principal_id, rb.role_id, rb.scope_type, rb.org_id, rb.app_id, rb.bundle_id::float8 AS bundle_id, rb.channel_id, rb.granted_by, rb.granted_at, rb.expires_at, rb.reason, rb.is_direct, rb.parent_binding_id
