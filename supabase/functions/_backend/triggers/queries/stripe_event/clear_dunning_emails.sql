UPDATE public.stripe_info
SET dunning_emails = ARRAY(
  SELECT e
  FROM unnest(COALESCE(dunning_emails, '{}'::text[])) AS e
  WHERE NOT (e = ANY(:sentEmails::text[]))
)
WHERE customer_id = :customerId
  AND cardinality(COALESCE(dunning_emails, '{}'::text[])) > 0
