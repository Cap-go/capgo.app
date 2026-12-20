SELECT app_id, push_update_enabled, push_update_install_mode, push_update_channel
FROM public.notification_app_settings
WHERE app_id = :appId
LIMIT 1
