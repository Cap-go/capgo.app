INSERT INTO public.notification_app_settings (
  owner_org, app_id, push_update_enabled, push_update_install_mode, push_update_channel, created_by
)
VALUES (
  :ownerOrg::uuid,
  :appId,
  :pushUpdateEnabled,
  :pushUpdateInstallMode,
  :pushUpdateChannel::nullable(text),
  :createdBy::nullable(uuid)
)
ON CONFLICT (app_id)
DO UPDATE SET
  updated_at = now(),
  push_update_enabled = EXCLUDED.push_update_enabled,
  push_update_install_mode = EXCLUDED.push_update_install_mode,
  push_update_channel = EXCLUDED.push_update_channel
RETURNING app_id, push_update_enabled, push_update_install_mode, push_update_channel
