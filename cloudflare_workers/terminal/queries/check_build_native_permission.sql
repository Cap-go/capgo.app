SELECT public.rbac_check_permission_direct(
  'app.build_native',
  :userId::uuid,
  :orgId::uuid,
  :appId::varchar,
  NULL::bigint,
  :apiKey::text
) AS ok
