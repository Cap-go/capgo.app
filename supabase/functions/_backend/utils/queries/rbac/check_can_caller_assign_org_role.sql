WITH input AS (
  SELECT
    :principalType::text AS principal_type,
    :principalId::uuid AS principal_id,
    :orgId::uuid AS org_id,
    :targetRoleName::text AS target_role_name
),
target_role AS (
  SELECT r.priority_rank
  FROM public.roles r
  CROSS JOIN input
  WHERE r.name = input.target_role_name
    AND r.scope_type = public.rbac_scope_org()
    AND r.is_assignable = true
  LIMIT 1
),
active_caller_bindings AS (
  SELECT rb.role_id
  FROM public.role_bindings rb
  CROSS JOIN input
  WHERE rb.principal_type = input.principal_type
    AND rb.principal_id = input.principal_id
    AND rb.org_id = input.org_id
    AND rb.scope_type = public.rbac_scope_org()
    AND (rb.expires_at IS NULL OR rb.expires_at > now())

  UNION ALL

  SELECT rb.role_id
  FROM public.group_members gm
  CROSS JOIN input
  INNER JOIN public.groups g
    ON g.id = gm.group_id
    AND g.org_id = input.org_id
  INNER JOIN public.role_bindings rb
    ON rb.principal_type = public.rbac_principal_group()
    AND rb.principal_id = gm.group_id
    AND rb.org_id = g.org_id
    AND rb.scope_type = public.rbac_scope_org()
  WHERE input.principal_type = public.rbac_principal_user()
    AND gm.user_id = input.principal_id
    AND (rb.expires_at IS NULL OR rb.expires_at > now())
),
caller_priority AS (
  SELECT COALESCE(MAX(r.priority_rank), 0) AS max_priority
  FROM active_caller_bindings acb
  INNER JOIN public.roles r
    ON r.id = acb.role_id
    AND r.scope_type = public.rbac_scope_org()
)
SELECT
  (SELECT max_priority FROM caller_priority) >= COALESCE(
    (SELECT priority_rank FROM target_role),
    2147483647
  ) AS allowed
