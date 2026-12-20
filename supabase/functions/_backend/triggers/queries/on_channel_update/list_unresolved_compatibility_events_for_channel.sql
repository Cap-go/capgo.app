SELECT id, platform, channel_id, previous_version_id, previous_version_name, current_version_id
FROM public.compatibility_events
WHERE app_id = :appId AND channel_id = :channelId AND resolved_at IS NULL
ORDER BY id DESC
LIMIT :scanLimit
