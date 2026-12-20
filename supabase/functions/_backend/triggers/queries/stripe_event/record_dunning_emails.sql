UPDATE public.stripe_info
SET dunning_emails = ARRAY(
  SELECT DISTINCT e
  FROM unnest(COALESCE(dunning_emails, '{}'::text[]) || :emails::text[]) AS e
  WHERE e IS NOT NULL AND e <> ''
  ORDER BY e
)
WHERE customer_id = :customerId
