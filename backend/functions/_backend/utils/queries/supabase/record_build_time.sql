SELECT public.record_build_time(
  p_org_id => :orgId::uuid,
  p_user_id => :userId::uuid,
  p_build_id => :buildId::varchar,
  p_platform => :platform::varchar,
  p_build_time_unit => :buildTimeSeconds::bigint,
  p_app_id => :appId::varchar
) AS result
