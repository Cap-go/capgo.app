SELECT c.id::float8 AS id, c.name
FROM public.channel_devices d
JOIN public.channels c ON d.channel_id = c.id AND c.app_id = d.app_id
WHERE d.device_id = :deviceId
  AND d.app_id = :appId
LIMIT 1
