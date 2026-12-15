SELECT mau, storage, build_time_unit
FROM public.plans
WHERE name = :planName
LIMIT 2
