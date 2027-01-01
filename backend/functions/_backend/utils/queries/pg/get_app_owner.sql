SELECT
  apps.owner_org,
  apps.channel_device_count::float8,
  apps.manifest_bundle_count::float8,
  apps.rollout_channel_count::float8,
  apps.rollout_paused_version_names,
  apps.expose_metadata,
  apps.allow_device_custom_id,
  apps.block_provider_infra_requests,
  apps.device_data_collection,
  CASE
    WHEN orgs.id IS NULL THEN NULL
    ELSE json_build_object(
      'created_by', orgs.created_by,
      'id', orgs.id,
      'management_email', orgs.management_email
    )
  END AS orgs,
  (
    EXISTS (
      SELECT 1
      FROM public.orgs o
      WHERE o.id = apps.owner_org
        AND COALESCE((to_jsonb(o) ->> 'has_usage_credits')::boolean, false) = true
    )
    OR EXISTS (
      SELECT 1
      FROM public.stripe_info
      WHERE stripe_info.customer_id = (
        SELECT o.customer_id
        FROM public.orgs o
        WHERE o.id = apps.owner_org
      )
      AND (
        (stripe_info.trial_at::date > :todayDate::date)
        OR stripe_info.status = 'succeeded'
      )
      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
    )
    OR (
      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL
    )
  ) AS plan_valid
FROM public.apps
LEFT JOIN public.orgs ON apps.owner_org = orgs.id
WHERE apps.app_id = :appId
LIMIT 1
