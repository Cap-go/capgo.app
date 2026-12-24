SELECT public.principal_can_manage_group_rank(
  :principalType::text,
  :principalId::uuid,
  :groupId::uuid
) AS allowed
