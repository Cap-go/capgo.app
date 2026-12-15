SELECT customer_id, auto_top_up_monthly_limit
FROM public.orgs
WHERE id = :orgId::uuid
LIMIT 2
