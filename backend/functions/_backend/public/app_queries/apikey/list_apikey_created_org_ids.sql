SELECT o.id::text AS id
FROM public.orgs AS o
WHERE o.created_via_apikey_rbac_id = :apikeyRbacId::uuid

