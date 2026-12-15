WITH input AS (
  SELECT
    :permission::text AS permission_key,
    :userId::uuid AS user_id,
    :appId::text AS app_id,
    :apikey::nullable(text) AS apikey
)
SELECT ch.id
FROM (
  SELECT
    a.app_id,
    public.rbac_check_permission_direct(
      input.permission_key,
      input.user_id,
      a.owner_org,
      a.app_id,
      NULL::bigint,
      input.apikey
    ) AS allowed
  FROM public.apps a
  CROSS JOIN input
  WHERE a.app_id = input.app_id
  OFFSET 0
) AS app_level
CROSS JOIN input
INNER JOIN public.channels ch ON ch.app_id = app_level.app_id
WHERE CASE
  WHEN EXISTS (
    SELECT 1
    FROM public.channel_permission_overrides o
    WHERE o.channel_id = ch.id
      AND o.permission_key = input.permission_key
  ) OR EXISTS (
    SELECT 1
    FROM public.role_bindings rb
    WHERE rb.scope_type = public.rbac_scope_channel()
      AND rb.channel_id = ch.rbac_id
  ) THEN NOT public.rbac_check_permission_direct(
    input.permission_key,
    input.user_id,
    ch.owner_org,
    ch.app_id,
    ch.id,
    input.apikey
  )
  ELSE NOT app_level.allowed
END
