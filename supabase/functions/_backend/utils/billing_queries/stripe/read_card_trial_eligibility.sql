WITH input AS (
  SELECT :customerId::nullable(text) AS customer_id
)
SELECT o.created_at, s.trial_at, s.paid_at, s.canceled_at, s.subscription_id, s.status, o.created_by, s.created_at AS provisioned_at
FROM public.orgs o
JOIN public.stripe_info s ON s.customer_id = o.customer_id
CROSS JOIN input
WHERE o.id = :orgId::uuid AND (input.customer_id IS NULL OR s.customer_id = input.customer_id)
LIMIT 2
