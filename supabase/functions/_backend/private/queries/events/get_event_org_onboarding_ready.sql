SELECT id, name, onboarding, website
FROM public.orgs
WHERE id = :orgId::uuid
LIMIT 2
