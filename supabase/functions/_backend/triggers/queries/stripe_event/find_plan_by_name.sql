SELECT *
FROM public.plans
WHERE name = :planName
LIMIT 2
