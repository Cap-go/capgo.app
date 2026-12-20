SELECT id, customer_id, management_email
FROM public.orgs
WHERE id = ANY(:orgIds::uuid[])
