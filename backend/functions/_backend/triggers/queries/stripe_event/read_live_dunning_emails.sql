UPDATE public.stripe_info
SET dunning_emails = dunning_emails
WHERE customer_id = :customerId
  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0
RETURNING dunning_emails
