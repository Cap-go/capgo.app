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
  COALESCE(to_jsonb(apps.serving_regions), 'null'::jsonb) AS serving_regions,
  COALESCE(to_jsonb(apps.serving_region_mode), 'null'::jsonb) AS serving_region_mode,
  (
    COALESCE((to_jsonb(orgs) ->> 'has_usage_credits')::boolean, false)
    OR orgs.customer_id IS NULL
    OR COALESCE((
      si.customer_id IS NOT NULL
      AND (
        (si.trial_at::date > :todayDate::date)
        OR si.status = 'succeeded'
      )
      AND (NOT :checkMau::boolean OR si.mau_exceeded = false)
      AND (NOT :checkStorage::boolean OR si.storage_exceeded = false)
    ), false)
  ) AS plan_valid,
  si.trial_at::text AS plan_trial_at
-- Unqualified region names resolve to src first, then legacy only for missing
-- columns. Keep explicit nulls as JSON null so invalid policies fail closed.
FROM (VALUES (ARRAY['EU','NA','SA','OC','AS_INDIA','AS_JAPAN','HK','AF','ME']::text[], 'route'::text))
  AS legacy(serving_regions, serving_region_mode)
CROSS JOIN LATERAL (
  SELECT src.app_id, src.owner_org, src.channel_device_count, src.manifest_bundle_count,
    src.rollout_channel_count, src.rollout_paused_version_names, src.expose_metadata,
    src.allow_device_custom_id, src.block_provider_infra_requests, src.device_data_collection,
    serving_regions, serving_region_mode
  FROM public.apps AS src
) AS apps
LEFT JOIN public.orgs ON apps.owner_org = orgs.id
LEFT JOIN public.stripe_info AS si ON si.customer_id = orgs.customer_id
WHERE apps.app_id = :appId
LIMIT 1
