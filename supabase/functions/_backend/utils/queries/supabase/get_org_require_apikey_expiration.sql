SELECT require_apikey_expiration
FROM public.orgs
WHERE id = :orgId
