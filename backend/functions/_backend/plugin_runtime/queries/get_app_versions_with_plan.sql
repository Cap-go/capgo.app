SELECT
  id::float8 AS id,
  owner_org,
  name,
  (
    EXISTS (
      SELECT 1
      FROM public.orgs
      WHERE orgs.id = app_versions.owner_org
        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true
    )
    OR EXISTS (
      SELECT 1
      FROM public.stripe_info
      WHERE stripe_info.customer_id = (
        SELECT orgs.customer_id
        FROM public.orgs
        WHERE orgs.id = app_versions.owner_org
      )
      AND (
        (stripe_info.trial_at::date > :todayDate::date)
        OR stripe_info.status = 'succeeded'
      )
      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
    )
    OR (
      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = app_versions.owner_org) IS NULL
    )
  ) AS plan_valid
FROM public.app_versions
WHERE app_id = :appId
  AND name IN (:versionName, 'builtin')
LIMIT 2
