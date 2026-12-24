SELECT public.find_best_plan_v3(
  mau => :mau::bigint,
  bandwidth => :bandwidth::double precision,
  storage => :storage::double precision,
  build_time_unit => :buildTimeUnit::bigint
) AS plan
