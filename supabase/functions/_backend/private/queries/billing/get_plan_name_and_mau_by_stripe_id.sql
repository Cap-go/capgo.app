SELECT name, mau
FROM public.plans
WHERE stripe_id = :stripeId
