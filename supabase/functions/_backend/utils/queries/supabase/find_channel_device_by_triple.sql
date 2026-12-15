SELECT *
FROM public.channel_devices
WHERE device_id = :deviceId
  AND channel_id = :channelId
  AND app_id = :appId
