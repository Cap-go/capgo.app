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
  CASE
    WHEN to_jsonb(apps) ? 'serving_regions' THEN to_jsonb(apps)->'serving_regions'
    ELSE '["EU","NA","SA","OC","AS_INDIA","AS_JAPAN","HK","AF","ME"]'::jsonb
  END AS serving_regions,
  CASE
    WHEN to_jsonb(apps) ? 'serving_region_mode' THEN to_jsonb(apps)->'serving_region_mode'
    ELSE '"route"'::jsonb
  END AS serving_region_mode,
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
        (stripe_info.trial_at::date > CURRENT_DATE)
        OR stripe_info.status = 'succeeded'
      )
      AND (NOT :checkMau::boolean OR stripe_info.mau_exceeded = false)
      AND (NOT :checkStorage::boolean OR stripe_info.storage_exceeded = false)
    )
    OR (
      (SELECT o.customer_id FROM public.orgs o WHERE o.id = apps.owner_org) IS NULL
    )
  ) AS plan_valid,
  (
    SELECT stripe_info.trial_at
    FROM public.stripe_info
    WHERE stripe_info.customer_id = (
      SELECT o.customer_id
      FROM public.orgs o
      WHERE o.id = apps.owner_org
    )
  )::text AS plan_trial_at
FROM public.apps
LEFT JOIN public.orgs ON apps.owner_org = orgs.id
WHERE apps.app_id = :appId
LIMIT 1
