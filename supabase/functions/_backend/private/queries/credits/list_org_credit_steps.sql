SELECT *
FROM public.capgo_credits_steps
WHERE org_id = :orgId::uuid
LIMIT 1000
