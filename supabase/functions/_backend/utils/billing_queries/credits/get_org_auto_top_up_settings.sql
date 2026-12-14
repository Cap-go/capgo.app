SELECT auto_top_up_enabled, auto_top_up_threshold, auto_top_up_monthly_limit, customer_id
FROM public.orgs
WHERE id = :orgId::uuid
LIMIT 2
