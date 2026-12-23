INSERT INTO public.stats (app_id, created_at, device_id, action, version_name, metadata)
VALUES (:appId, :createdAt::timestamptz, :deviceId, :action::public.stats_action, :versionName, :metadata::nullable(jsonb))
