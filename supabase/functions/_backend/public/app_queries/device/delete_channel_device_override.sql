DELETE FROM public.channel_devices
WHERE app_id = :appId
  AND (device_id = ANY(:candidateDeviceIds::text[]) OR LOWER(BTRIM(device_id, E' \t\r\n')) = :normalizedDeviceId)
