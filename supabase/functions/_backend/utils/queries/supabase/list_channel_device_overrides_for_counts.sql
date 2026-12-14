SELECT cd.device_id, cd.channel_id,
  (SELECT json_build_object('name', ch.name) FROM public.channels ch WHERE ch.id = cd.channel_id) AS channels
FROM public.channel_devices cd
WHERE cd.app_id = :appId
ORDER BY cd.updated_at DESC
LIMIT :scanLimit
