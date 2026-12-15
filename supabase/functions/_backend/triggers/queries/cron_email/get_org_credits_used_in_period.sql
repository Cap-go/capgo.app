SELECT public.get_org_credits_used_in_period(
  p_org_id => :orgId,
  p_start => :startTs::timestamptz,
  p_end => :endTs::timestamptz
) AS credits
