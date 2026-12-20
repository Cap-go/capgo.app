UPDATE public.stripe_info
SET customer_country = :customerCountry::nullable(text)
WHERE customer_id = :customerId
RETURNING 1 AS ok
