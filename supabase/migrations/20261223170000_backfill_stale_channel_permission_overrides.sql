-- One-time cleanup on apps that already have transfer_history: drop stale
-- app-scoped ACL before overrides so old bindings cannot widen access.
DELETE FROM public.role_bindings AS bindings
USING public.apps AS apps
WHERE bindings.app_id = apps.id
  AND bindings.scope_type IN (
    public.rbac_scope_app(),
    public.rbac_scope_channel(),
    public.rbac_scope_bundle()
  )
  AND bindings.org_id IS DISTINCT FROM apps.owner_org
  AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0;

DELETE FROM public.channel_permission_overrides AS overrides
USING public.channels AS channels
INNER JOIN public.apps AS apps ON apps.app_id = channels.app_id
WHERE overrides.channel_id = channels.id
  AND COALESCE(pg_catalog.array_length(apps.transfer_history, 1), 0) > 0
  AND NOT rbac_internal.channel_override_principal_in_org(
    overrides.principal_type,
    overrides.principal_id,
    apps.owner_org
  );