SELECT management_email, name, website, onboarding
FROM public.orgs
WHERE id = :orgId::uuid
