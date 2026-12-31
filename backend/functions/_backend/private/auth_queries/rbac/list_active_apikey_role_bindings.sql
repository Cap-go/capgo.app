SELECT rb.role_id, r.priority_rank AS role_priority_rank, rb.scope_type, rb.org_id, rb.app_id, rb.bundle_id::float8 AS bundle_id, rb.channel_id
FROM public.role_bindings AS rb
INNER JOIN public.roles AS r
  ON r.id = rb.role_id
  AND r.scope_type = rb.scope_type
WHERE rb.principal_type = public.rbac_principal_apikey()
  AND rb.principal_id = :apikeyRbacId::uuid
  -- clock_timestamp(): the transaction may have waited for locks since now().
  AND (rb.expires_at IS NULL OR rb.expires_at > pg_catalog.clock_timestamp())
  -- As in rbac_has_permission, channel_preview grants nothing once its app_preview parent expired.
  AND (
    r.name <> 'channel_preview'
    OR EXISTS (
      SELECT 1
      FROM public.role_bindings AS parent_binding
      WHERE parent_binding.id = rb.parent_binding_id
        AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > pg_catalog.clock_timestamp())
    )
  )
