SELECT s.status, s.trial_at::text AS trial_at, (s.trial_at::date)::text AS trial_date,
  s.mau_exceeded, s.storage_exceeded, s.bandwidth_exceeded
FROM public.stripe_info s
WHERE s.customer_id = :customerId
LIMIT 1
