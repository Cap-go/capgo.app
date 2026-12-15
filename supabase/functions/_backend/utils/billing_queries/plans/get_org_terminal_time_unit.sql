SELECT public.get_org_terminal_time_unit(
  :orgId::uuid,
  :cycleStart::timestamptz,
  :cycleEnd::timestamptz
) AS seconds
