SELECT si.extra_mau
FROM public.orgs o
LEFT JOIN public.stripe_info si ON si.customer_id = o.customer_id
WHERE o.id = :orgId
