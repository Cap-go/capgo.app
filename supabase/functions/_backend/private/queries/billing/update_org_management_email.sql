UPDATE public.orgs
SET management_email = :email
WHERE id = :orgId::uuid
RETURNING id
