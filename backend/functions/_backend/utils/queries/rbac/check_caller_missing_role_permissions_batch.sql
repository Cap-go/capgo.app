WITH RECURSIVE input_checks AS (
  SELECT
    entry.idx,
    entry.role_id,
    entry.org_id,
    entry.public_app_id,
    entry.channel_id
  FROM jsonb_to_recordset(:checks::jsonb) AS entry(
    idx int4,
    role_id uuid,
    org_id uuid,
    public_app_id text,
    channel_id int8
  )
),
distinct_roles AS (
  SELECT DISTINCT role_id
  FROM input_checks
),
target_roles AS (
  SELECT
    roles.id AS root_role_id,
    roles.id AS role_id,
    roles.scope_type
  FROM public.roles
  INNER JOIN distinct_roles
    ON distinct_roles.role_id = roles.id

  UNION

  SELECT
    target_roles.root_role_id,
    role_hierarchy.child_role_id,
    target_roles.scope_type
  FROM target_roles
  INNER JOIN public.role_hierarchy
    ON role_hierarchy.parent_role_id = target_roles.role_id
  INNER JOIN public.roles AS child_role
    ON child_role.id = role_hierarchy.child_role_id
    AND child_role.scope_type = target_roles.scope_type
),
required_permissions AS (
  SELECT DISTINCT
    target_roles.root_role_id,
    permission.key AS permission_key
  FROM target_roles
  INNER JOIN public.role_permissions AS role_permission
    ON role_permission.role_id = target_roles.role_id
  INNER JOIN public.permissions AS permission
    ON permission.id = role_permission.permission_id
  WHERE NOT EXISTS (
    SELECT 1
    FROM public.role_permissions AS baseline_permission
    INNER JOIN public.roles AS baseline_role
      ON baseline_role.id = baseline_permission.role_id
    WHERE baseline_role.name = public.rbac_role_org_member()
      AND baseline_permission.permission_id = permission.id
  )
)
SELECT
  input_checks.idx,
  EXISTS (
    SELECT 1
    FROM required_permissions
    WHERE required_permissions.root_role_id = input_checks.role_id
      AND NOT public.rbac_check_permission_direct(
        required_permissions.permission_key,
        :callerUserId::uuid,
        input_checks.org_id,
        input_checks.public_app_id,
        input_checks.channel_id,
        :callerApikey::nullable(text)
      )
  ) AS missing_permission
FROM input_checks
ORDER BY input_checks.idx
