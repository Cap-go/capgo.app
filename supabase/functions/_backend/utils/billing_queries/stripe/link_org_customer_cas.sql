UPDATE public.orgs
SET customer_id = :customerId
WHERE id = :orgId::uuid AND customer_id IS NOT DISTINCT FROM :observedCustomerId::nullable(text)
RETURNING customer_id
