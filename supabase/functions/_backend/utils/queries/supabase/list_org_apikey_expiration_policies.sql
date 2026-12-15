SELECT id, require_apikey_expiration, max_apikey_expiration_days
FROM public.orgs
WHERE id = ANY(:orgIds::uuid[])
