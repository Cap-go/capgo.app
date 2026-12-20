INSERT INTO public.version_usage (version_name, app_id, action, channel_name, channel_id)
VALUES (:versionName, :appId, :action::public.version_action, :channelName::nullable(text), :channelId::nullable(int8))
