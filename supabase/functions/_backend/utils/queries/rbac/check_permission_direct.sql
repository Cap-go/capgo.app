SELECT public.rbac_check_permission_direct(
  :permission,
  :userId::uuid,
  :orgId::nullable(uuid),
  :appId::nullable(text),
  :channelId::nullable(int8),
  :apikey::nullable(text)
) AS allowed
