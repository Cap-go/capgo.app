SELECT id, app_id, public, ios, android, electron, updated_at, created_at
FROM public.channels
WHERE id = :channelId
