SELECT
  d.app_id,
  d.device_id,
  c.id::float8 AS channel_id,
  c.allow_device_self_set,
  c.name
FROM public.channel_devices d
LEFT JOIN public.channels c ON d.channel_id = c.id
WHERE d.app_id = :appId
  AND d.device_id = :deviceId
LIMIT 1
