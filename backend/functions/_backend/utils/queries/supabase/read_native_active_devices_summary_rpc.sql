SELECT *
FROM public.read_native_active_devices_summary(
  p_app_id => :appId::varchar,
  p_period_start => :periodStart::timestamp,
  p_period_end => :periodEnd::timestamp
)
