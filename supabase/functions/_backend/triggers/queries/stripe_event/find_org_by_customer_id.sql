SELECT id, management_email, created_by, name, customer_id, signup_plugin
FROM public.orgs
WHERE customer_id = :customerId
LIMIT 2
