SELECT
  owner_org,
  (
    EXISTS (
      SELECT 1
      FROM public.orgs
      WHERE orgs.id = apps.owner_org
        AND COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false) = true
    )
    OR EXISTS (
      SELECT 1
      FROM public.stripe_info
      WHERE stripe_info.customer_id = (
        SELECT orgs.customer_id
        FROM public.orgs
        WHERE orgs.id = apps.owner_org
      )
      AND (
        (stripe_info.trial_at::date > :todayDate::date)
        OR stripe_info.status = 'succeeded'
      )
      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
    )
    OR (
      (SELECT orgs.customer_id FROM public.orgs WHERE orgs.id = apps.owner_org) IS NULL
    )
  ) AS plan_valid
FROM public.apps
WHERE app_id = :appId
LIMIT 1
