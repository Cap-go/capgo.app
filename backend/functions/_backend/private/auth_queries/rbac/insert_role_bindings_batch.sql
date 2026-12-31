INSERT INTO public.role_bindings (
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  bundle_id,
  channel_id,
  granted_by,
  reason,
  is_direct
)
SELECT
  entry.principal_type,
  entry.principal_id,
  entry.role_id,
  entry.scope_type,
  entry.org_id,
  entry.app_id,
  entry.bundle_id,
  entry.channel_id,
  entry.granted_by,
  entry.reason,
  true
FROM jsonb_to_recordset(:bindings::jsonb) AS entry(
  principal_type text,
  principal_id uuid,
  role_id uuid,
  scope_type text,
  org_id uuid,
  app_id uuid,
  bundle_id bigint,
  channel_id uuid,
  granted_by uuid,
  reason text
)
RETURNING
  id,
  principal_type,
  principal_id,
  role_id,
  scope_type,
  org_id,
  app_id,
  bundle_id::float8 AS bundle_id,
  channel_id,
  granted_by,
  granted_at,
  expires_at,
  reason,
  is_direct,
  parent_binding_id
