SELECT name, stripe_id, stripe_id_us, mau
FROM public.plans
WHERE mau >= :estimatedMau
ORDER BY mau ASC
LIMIT 1
