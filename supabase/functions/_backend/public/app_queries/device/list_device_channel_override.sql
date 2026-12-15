SELECT
  cd.channel_id,
  (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name
FROM public.channel_devices cd
WHERE cd.device_id = :deviceId AND cd.app_id = :appId
LIMIT 2
