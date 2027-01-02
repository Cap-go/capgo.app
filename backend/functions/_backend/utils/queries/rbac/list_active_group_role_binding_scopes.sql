SELECT
  role_bindings.id,
  role_bindings.role_id,
  role_bindings.org_id,
  role_bindings.scope_type,
  apps.app_id AS public_app_id,
  channels.id AS legacy_channel_id,
  app_versions.id AS resolved_bundle_id,
  role_bindings.scope_type IN (public.rbac_scope_org(), public.rbac_scope_app())
    AND public.group_role_has_channel_denial(
      role_bindings.role_id, role_bindings.org_id, role_bindings.app_id,
      :callerUserId::uuid, :callerApikey::nullable(text)
    ) AS has_channel_denial
FROM public.role_bindings
LEFT JOIN public.apps
  ON apps.id = role_bindings.app_id
  AND apps.owner_org = role_bindings.org_id
LEFT JOIN public.app_versions
  ON app_versions.id = role_bindings.bundle_id
  AND app_versions.app_id = apps.app_id
  AND app_versions.owner_org = role_bindings.org_id
LEFT JOIN public.channels
  ON channels.rbac_id = role_bindings.channel_id
  AND channels.owner_org = role_bindings.org_id
  AND (apps.app_id IS NULL OR channels.app_id = apps.app_id)
WHERE role_bindings.principal_type = public.rbac_principal_group()
  AND role_bindings.principal_id = :groupId::uuid
  AND role_bindings.org_id = :orgId::uuid
  AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())