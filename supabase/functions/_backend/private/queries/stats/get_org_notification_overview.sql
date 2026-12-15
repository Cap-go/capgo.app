WITH input AS (
  SELECT :orgId::uuid AS org_id
)
SELECT
  (SELECT COUNT(*)::int FROM public.notification_campaigns WHERE owner_org = input.org_id) AS campaigns,
  (SELECT COUNT(*)::int FROM public.notification_provider_configs WHERE owner_org = input.org_id AND status = 'configured') AS configured_providers,
  COALESCE(
    (
      SELECT array_agg(app_id ORDER BY app_id)
      FROM public.apps
      WHERE owner_org = input.org_id
    ),
    '{}'::text[]
  ) AS app_ids
FROM input
