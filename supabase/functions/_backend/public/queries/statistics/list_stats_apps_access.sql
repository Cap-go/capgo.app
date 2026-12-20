WITH input AS (
  SELECT apps.app_id, apps.owner_org
  FROM public.apps
  WHERE apps.app_id = ANY(:appIds::varchar[])
),
org_access AS (
  SELECT orgs.owner_org, public.request_has_org_read_access(orgs.owner_org) AS org_read
  FROM (SELECT DISTINCT input.owner_org FROM input WHERE input.owner_org IS NOT NULL) AS orgs
)
SELECT
  input.app_id,
  input.owner_org,
  COALESCE(org_access.org_read, false) AS org_read,
  CASE WHEN input.owner_org IS NULL THEN false
    ELSE public.request_has_app_read_access(input.owner_org, input.app_id)
  END AS app_read
FROM input
LEFT JOIN org_access ON org_access.owner_org = input.owner_org
