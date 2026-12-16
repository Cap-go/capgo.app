DELETE FROM public.channel_devices
WHERE app_id = :appId
  AND device_id = :deviceId
