SELECT *
FROM public.read_device_usage(
  p_app_id => :appId::varchar,
  p_period_start => :periodStart::timestamp,
  p_period_end => :periodEnd::timestamp
)
