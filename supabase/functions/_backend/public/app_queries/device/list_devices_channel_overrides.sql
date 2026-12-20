SELECT
  cd.device_id,
  cd.channel_id,
  (SELECT ch.name FROM public.channels ch WHERE ch.id = cd.channel_id) AS channel_name
FROM public.channel_devices cd
WHERE cd.device_id = ANY(:deviceIds::text[]) AND cd.app_id = :appId
