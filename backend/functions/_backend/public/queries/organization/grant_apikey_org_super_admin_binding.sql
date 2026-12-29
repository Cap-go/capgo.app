SELECT public.grant_apikey_org_super_admin_on_org_create(
  :apikeyRbacId::uuid,
  :roleId::uuid,
  :orgId::uuid,
  :grantedBy::uuid
)