SELECT * FROM public.plans WHERE name = :planName::nullable(text) LIMIT 2
