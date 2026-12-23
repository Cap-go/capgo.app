WITH input AS (
  SELECT :orgId::uuid AS org_id
),
active_users AS (
  SELECT DISTINCT
    'user'::text AS type,
    users.id,
    users.email AS label,
    NULL::text AS detail
  FROM input
  CROSS JOIN public.users users
  WHERE EXISTS (
    SELECT 1
    FROM public.role_bindings role_bindings
    WHERE role_bindings.principal_type = public.rbac_principal_user()
      AND role_bindings.principal_id = users.id
      AND role_bindings.org_id = input.org_id
      AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
  )
),
org_groups AS (
  SELECT
    'group'::text AS type,
    groups.id,
    groups.name AS label,
    groups.description AS detail
  FROM input
  INNER JOIN public.groups groups ON groups.org_id = input.org_id
)
SELECT type, id, label, detail
FROM active_users
UNION ALL
SELECT type, id, label, detail
FROM org_groups
ORDER BY label
