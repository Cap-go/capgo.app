WITH RECURSIVE input AS (
  SELECT :parentRbacId::uuid AS parent_rbac_id, :subkeyRbacId::uuid AS subkey_rbac_id
),
child_direct_bindings AS (
  SELECT
    rb.role_id,
    rb.scope_type,
    rb.org_id,
    rb.app_id,
    rb.bundle_id,
    rb.channel_id
  FROM public.role_bindings AS rb
  CROSS JOIN input
  INNER JOIN public.roles AS child_role
    ON child_role.id = rb.role_id
    AND child_role.scope_type = rb.scope_type
  WHERE rb.principal_type = public.rbac_principal_apikey()
    AND rb.principal_id = input.subkey_rbac_id
    AND (rb.expires_at IS NULL OR rb.expires_at > now())
    AND (
      child_role.name <> 'channel_preview'
      OR (
        rb.is_direct IS FALSE
        AND rb.parent_binding_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.role_bindings AS parent_binding
          INNER JOIN public.roles AS parent_role
            ON parent_role.id = parent_binding.role_id
            AND parent_role.scope_type = parent_binding.scope_type
          WHERE parent_binding.id = rb.parent_binding_id
            AND parent_binding.principal_type = rb.principal_type
            AND parent_binding.principal_id = rb.principal_id
            AND parent_binding.scope_type = public.rbac_scope_app()
            AND parent_binding.org_id = rb.org_id
            AND parent_binding.app_id = rb.app_id
            AND parent_role.name = 'app_preview'
            AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())
        )
      )
    )
),
child_role_closure AS (
  SELECT
    child_direct_bindings.role_id,
    child_direct_bindings.role_id AS effective_role_id,
    child_direct_bindings.scope_type,
    child_direct_bindings.org_id,
    child_direct_bindings.app_id,
    child_direct_bindings.bundle_id,
    child_direct_bindings.channel_id
  FROM child_direct_bindings

  UNION

  SELECT
    child_role_closure.role_id,
    role_hierarchy.child_role_id,
    child_role_closure.scope_type,
    child_role_closure.org_id,
    child_role_closure.app_id,
    child_role_closure.bundle_id,
    child_role_closure.channel_id
  FROM child_role_closure
  INNER JOIN public.role_hierarchy
    ON role_hierarchy.parent_role_id = child_role_closure.effective_role_id
  INNER JOIN public.roles AS child_role
    ON child_role.id = role_hierarchy.child_role_id
    AND child_role.scope_type = child_role_closure.scope_type
),
child_permissions AS (
  SELECT DISTINCT
    permissions.key AS permission_key,
    child_role_closure.scope_type,
    child_role_closure.org_id,
    child_role_closure.app_id,
    child_role_closure.bundle_id,
    child_role_closure.channel_id
  FROM child_role_closure
  INNER JOIN public.role_permissions
    ON role_permissions.role_id = child_role_closure.effective_role_id
  INNER JOIN public.permissions
    ON permissions.id = role_permissions.permission_id
),
uncovered_permission AS (
  SELECT child_permissions.permission_key
  FROM child_permissions
  CROSS JOIN input
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.role_bindings AS parent_binding
    WHERE parent_binding.principal_type = public.rbac_principal_apikey()
      AND parent_binding.principal_id = input.parent_rbac_id
      AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())
      AND (
        (
          parent_binding.scope_type = public.rbac_scope_org()
          AND parent_binding.org_id = child_permissions.org_id
        )
        OR (
          child_permissions.scope_type IN (
            public.rbac_scope_app(),
            public.rbac_scope_bundle(),
            public.rbac_scope_channel()
          )
          AND parent_binding.scope_type = public.rbac_scope_app()
          AND parent_binding.org_id = child_permissions.org_id
          AND parent_binding.app_id = child_permissions.app_id
        )
        OR (
          child_permissions.scope_type IN (
            public.rbac_scope_bundle(),
            public.rbac_scope_channel()
          )
          AND parent_binding.scope_type = public.rbac_scope_bundle()
          AND parent_binding.org_id = child_permissions.org_id
          AND parent_binding.app_id = child_permissions.app_id
          AND parent_binding.bundle_id = child_permissions.bundle_id
        )
        OR (
          child_permissions.scope_type = public.rbac_scope_channel()
          AND parent_binding.scope_type = public.rbac_scope_channel()
          AND parent_binding.org_id = child_permissions.org_id
          AND parent_binding.app_id = child_permissions.app_id
          AND parent_binding.channel_id = child_permissions.channel_id
        )
      )
      AND EXISTS (
        WITH RECURSIVE parent_role_closure AS (
          SELECT parent_binding.role_id AS effective_role_id

          UNION

          SELECT role_hierarchy.child_role_id
          FROM parent_role_closure
          INNER JOIN public.role_hierarchy
            ON role_hierarchy.parent_role_id = parent_role_closure.effective_role_id
          INNER JOIN public.roles AS inherited_role
            ON inherited_role.id = role_hierarchy.child_role_id
            AND inherited_role.scope_type = parent_binding.scope_type
        )
        SELECT 1
        FROM parent_role_closure
        INNER JOIN public.role_permissions
          ON role_permissions.role_id = parent_role_closure.effective_role_id
        INNER JOIN public.permissions
          ON permissions.id = role_permissions.permission_id
        WHERE permissions.key = child_permissions.permission_key
      )
  )
  LIMIT 1
),
uncovered_global AS (
  SELECT child_global.permission_key
  FROM public.apikey_global_permissions AS child_global
  CROSS JOIN input
  WHERE child_global.apikey_rbac_id = input.subkey_rbac_id
    AND NOT EXISTS (
      SELECT 1
      FROM public.apikey_global_permissions AS parent_global
      WHERE parent_global.apikey_rbac_id = input.parent_rbac_id
        AND parent_global.permission_key = child_global.permission_key
    )
  LIMIT 1
)
SELECT (
  NOT EXISTS (SELECT 1 FROM uncovered_permission)
  AND NOT EXISTS (SELECT 1 FROM uncovered_global)
) AS can_delegate
