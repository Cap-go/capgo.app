SELECT si.is_good_plan
FROM public.orgs AS o
JOIN public.stripe_info AS si ON si.customer_id = o.customer_id
WHERE o.id = :orgId::uuid
LIMIT 1
