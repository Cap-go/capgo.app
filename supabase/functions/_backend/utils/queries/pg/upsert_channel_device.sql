INSERT INTO public.channel_devices (device_id, channel_id, app_id, owner_org, is_self_set)
VALUES (:deviceId, :channelId, :appId, :ownerOrg, true)
ON CONFLICT (device_id, app_id) DO UPDATE
SET channel_id = excluded.channel_id,
    is_self_set = true,
    updated_at = :updatedAt
