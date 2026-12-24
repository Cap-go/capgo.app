WITH input AS (
  SELECT :deviceId::text AS device_id
)
DELETE FROM public.channel_devices cd
USING input
WHERE cd.app_id = :appId
  AND cd.device_id <> input.device_id
  AND (cd.device_id = :rawDeviceId OR LOWER(BTRIM(cd.device_id, E' 	
')) = input.device_id)
