SELECT
  orgs.management_email,
  orgs.email_preferences
FROM public.orgs
WHERE orgs.id = :orgId
LIMIT 1
