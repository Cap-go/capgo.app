SELECT id, app_id, owner_org, user_id, name, icon_url, last_version, created_at, updated_at, retention, default_upload_channel,
  channel_device_count, manifest_bundle_count, rollout_channel_count, expose_metadata, allow_preview, allow_device_custom_id,
  need_onboarding, existing_app, created_from_onboarding, onboarding_completed_at, ios_store_url, android_store_url,
  build_timeout_seconds, build_timeout_updated_at, block_provider_infra_requests, bundle_incompatible_alert,
  serving_regions, serving_region_mode
FROM public.apps
