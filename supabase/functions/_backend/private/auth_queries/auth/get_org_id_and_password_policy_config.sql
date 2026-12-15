SELECT id, password_policy_config
FROM public.orgs
WHERE id = :orgId
