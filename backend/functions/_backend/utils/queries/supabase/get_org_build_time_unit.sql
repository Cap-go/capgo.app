SELECT *
FROM public.get_org_build_time_unit(
  p_org_id => :orgId::uuid,
  p_start_date => :startDate::date,
  p_end_date => :endDate::date
)
