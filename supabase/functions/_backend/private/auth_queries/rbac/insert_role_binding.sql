INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, channel_id, granted_by, reason, is_direct)
VALUES (:principalType, :principalId, :roleId, :scopeType, :orgId, :appId::nullable(uuid), :bundleId::nullable(bigint), :channelId::nullable(uuid), :grantedBy, :reason::nullable(text), true)
RETURNING id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id
