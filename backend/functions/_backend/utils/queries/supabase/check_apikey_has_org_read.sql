SELECT public.rbac_has_permission(
  public.rbac_principal_apikey(),
  :apikeyRbacId::uuid,
  public.rbac_perm_org_read(),
  :orgId::uuid,
  NULL::varchar,
  NULL::bigint
) AS allowed
