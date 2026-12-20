UPDATE public.stripe_info
SET customer_country = :customerCountry::nullable(text),
    billing_address = :billingAddress::nullable(jsonb),
    billing_currency = :billingCurrency::nullable(text)
WHERE customer_id = :customerId AND billing_account = :billingAccount
RETURNING customer_id
