SELECT customer_id, management_email, created_by, name
FROM public.orgs
WHERE id = :orgId::uuid
