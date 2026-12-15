SELECT (s.trial_at::date > CURRENT_DATE AND s.status IS DISTINCT FROM 'succeeded') AS trial, p.name AS plan_name
FROM public.stripe_info s
LEFT JOIN public.plans p ON p.stripe_id = s.product_id OR p.stripe_id_us = s.product_id
WHERE s.customer_id = :customerId
