SELECT step_min, step_max, price_per_unit
FROM public.capgo_credits_steps
WHERE type = :stepType AND org_id IS NULL
