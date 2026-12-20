SELECT id::float8 AS id, name, ios, android, electron, public
FROM public.channels
WHERE app_id = :appId
  AND name = :channelName
