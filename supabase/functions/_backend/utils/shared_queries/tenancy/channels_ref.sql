SELECT id, rbac_id, app_id, owner_org, name, created_at, updated_at, created_by, version, public, ios, android, electron,
  allow_device_self_set, allow_emulator, allow_dev, allow_device, allow_prod, disable_auto_update,
  disable_auto_update_under_native, update_package, rollout_id, rollout_version, rollout_enabled, rollout_percentage_bps,
  rollout_paused_at, rollout_pause_reason, paused_at, review_hold_versions, bundle_alert_enabled
FROM public.channels
