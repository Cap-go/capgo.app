WITH opted_users AS (
  SELECT u.id
  FROM public.users u
  WHERE u.email_preferences @> '{"security_updates": true}'::jsonb
),
opted_orgs AS (
  SELECT DISTINCT ou.org_id
  FROM public.org_users ou
  INNER JOIN opted_users oui ON oui.id = ou.user_id
)
SELECT
  (SELECT COUNT(*)::int FROM opted_users) AS users_opted_in,
  (SELECT COUNT(*)::int FROM opted_orgs) AS orgs_opted_in,
  (
    SELECT COUNT(*)::int
    FROM public.apps a
    WHERE a.owner_org IN (SELECT org_id FROM opted_orgs)
  ) AS apps_in_opted_in_orgs
