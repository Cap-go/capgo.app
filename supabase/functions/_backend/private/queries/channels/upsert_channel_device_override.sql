INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)
VALUES (:appId, :channelId::int8, :deviceId, :ownerOrg::uuid, :isSelfSet::boolean)
ON CONFLICT (app_id, device_id) DO UPDATE SET
  app_id = EXCLUDED.app_id,
  channel_id = EXCLUDED.channel_id,
  device_id = EXCLUDED.device_id,
  owner_org = EXCLUDED.owner_org,
  is_self_set = EXCLUDED.is_self_set
