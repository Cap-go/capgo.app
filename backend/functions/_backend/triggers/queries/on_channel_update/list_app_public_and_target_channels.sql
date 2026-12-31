SELECT id, app_id, public, ios, android, electron, version, updated_at, created_at
FROM public.channels
WHERE app_id = :appId AND (public = true OR id = :channelId)
ORDER BY updated_at DESC, created_at DESC, id DESC
