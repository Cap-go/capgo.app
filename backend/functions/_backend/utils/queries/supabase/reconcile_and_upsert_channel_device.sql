WITH input AS (
  SELECT
    :appId::varchar AS app_id,
    :channelId::bigint AS channel_id,
    :deviceId::text AS device_id,
    :ownerOrg::nullable(uuid) AS owner_org,
    :isSelfSet::boolean AS is_self_set,
    :rawDeviceId::text AS raw_device_id
),
remaining_legacy AS (
  SELECT 1
  FROM public.channel_devices cd
  CROSS JOIN input
  WHERE cd.app_id = input.app_id
    AND cd.device_id <> input.device_id
    AND (cd.device_id = input.raw_device_id OR LOWER(BTRIM(cd.device_id, E' 	
')) = input.device_id)
  LIMIT 1
),
upserted AS (
  INSERT INTO public.channel_devices (app_id, channel_id, device_id, owner_org, is_self_set)
  SELECT input.app_id, input.channel_id, input.device_id, input.owner_org, input.is_self_set
  FROM input
  WHERE NOT EXISTS (SELECT 1 FROM remaining_legacy)
  ON CONFLICT (app_id, device_id) DO UPDATE SET
    channel_id = EXCLUDED.channel_id,
    owner_org = EXCLUDED.owner_org,
    is_self_set = EXCLUDED.is_self_set
  WHERE channel_devices.channel_id IS DISTINCT FROM EXCLUDED.channel_id
    OR channel_devices.owner_org IS DISTINCT FROM EXCLUDED.owner_org
    OR channel_devices.is_self_set IS DISTINCT FROM EXCLUDED.is_self_set
  RETURNING device_id
)
SELECT EXISTS (SELECT 1 FROM remaining_legacy) AS has_legacy_conflict
