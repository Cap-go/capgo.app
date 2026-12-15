DELETE FROM public.channels
WHERE app_id = :appId::text AND version IS NULL AND updated_at = created_at
  AND name IN (SELECT channel_data.name FROM jsonb_to_recordset(:channelRows::jsonb) AS channel_data(name text))
