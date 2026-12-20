UPDATE public.orgs
SET management_email = :managementEmail
WHERE id = :orgId AND customer_id = :customerId
RETURNING id
