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
    WHEN app_json.j ? 'serving_regions' THEN app_json.j -> 'serving_regions'
    ELSE '["EU","NA","SA","OC","AS_INDIA","AS_JAPAN","HK","AF","ME"]'::jsonb
  END AS serving_regions,
  CASE
    WHEN app_json.j ? 'serving_region_mode' THEN app_json.j -> 'serving_region_mode'
    ELSE '"route"'::jsonb
  END AS serving_region_mode,
  (
    COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false)
    OR orgs.customer_id IS NULL
    OR COALESCE((
      si.customer_id IS NOT NULL
      AND (
        (si.trial_at::date > CURRENT_DATE)
        OR si.status = 'succeeded'
      )
      AND (NOT :checkMau::boolean OR si.mau_exceeded = false)
      AND (NOT :checkStorage::boolean OR si.storage_exceeded = false)
    ), false)
  ) AS plan_valid,
  si.trial_at::text AS plan_trial_at
FROM public.apps
CROSS JOIN LATERAL (SELECT to_jsonb(apps) AS j) AS app_json
LEFT JOIN public.orgs ON apps.owner_org = orgs.id
LEFT JOIN public.stripe_info AS si ON si.customer_id = orgs.customer_id
WHERE apps.app_id = :appId
LIMIT 1
