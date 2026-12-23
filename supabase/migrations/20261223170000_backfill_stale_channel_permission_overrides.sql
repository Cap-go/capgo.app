-- Drop channel permission overrides left on an app when the principal no
-- longer belongs to the app owner org (for example after a past transfer).
DELETE FROM public.channel_permission_overrides AS overrides
USING public.channels AS channels
INNER JOIN public.apps AS apps ON apps.app_id = channels.app_id
WHERE overrides.channel_id = channels.id
  AND NOT rbac_internal.channel_override_principal_in_org(
    overrides.principal_type,
    overrides.principal_id,
    apps.owner_org
  );