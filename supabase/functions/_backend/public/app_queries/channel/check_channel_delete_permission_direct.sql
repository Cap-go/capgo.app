SELECT public.rbac_check_permission_direct(
  public.rbac_perm_channel_delete(),
  :userId::uuid,
  :ownerOrg::uuid,
  :appId::varchar,
  :channelId::bigint,
  :effectiveApikey::text
) AS allowed
