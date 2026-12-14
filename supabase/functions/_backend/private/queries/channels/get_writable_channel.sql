SELECT id, app_id, owner_org, public
FROM public.channels
WHERE app_id = :appId AND id = :channelId::int8
