DELETE FROM public.channels
WHERE id = :channelId::bigint AND app_id = :appId AND name = :name
RETURNING id
