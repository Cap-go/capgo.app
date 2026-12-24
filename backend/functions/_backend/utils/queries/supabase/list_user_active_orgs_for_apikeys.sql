WITH input AS (
  SELECT :userId::uuid AS user_id
)
SELECT DISTINCT rb.org_id
FROM public.role_bindings rb
CROSS JOIN input
WHERE rb.principal_type = public.rbac_principal_user()
  AND rb.principal_id = input.user_id
  AND rb.org_id IS NOT NULL
  AND (rb.expires_at IS NULL OR rb.expires_at > now())

UNION

SELECT DISTINCT g.org_id
FROM public.group_members gm
CROSS JOIN input
INNER JOIN public.groups g ON g.id = gm.group_id
INNER JOIN public.role_bindings rb
  ON rb.principal_type = public.rbac_principal_group()
  AND rb.principal_id = gm.group_id
  AND rb.org_id = g.org_id
WHERE gm.user_id = input.user_id
  AND rb.org_id IS NOT NULL
  AND (rb.expires_at IS NULL OR rb.expires_at > now())
