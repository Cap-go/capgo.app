SELECT id::float8 AS id, name, allow_device_self_set, public, owner_org
FROM public.channels
WHERE app_id = :appId
  AND name = :channelName
LIMIT 1
