SELECT *
FROM public.read_version_usage(
  p_app_id => :appId::varchar,
  p_period_start => :periodStart::timestamp,
  p_period_end => :periodEnd::timestamp,
  p_channel_name => :channelName::nullable(text),
  p_channel_id => :channelId::nullable(int8)
)
