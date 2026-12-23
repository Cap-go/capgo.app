WITH input AS (
  SELECT
    :channelId::nullable(int8) AS channel_id,
    :deviceIds::nullable(text[]) AS device_ids
)
SELECT cd.device_id
FROM public.channel_devices cd
CROSS JOIN input
WHERE cd.app_id = :appId
  AND (input.channel_id IS NULL OR cd.channel_id = input.channel_id)
  AND (input.device_ids IS NULL OR cd.device_id = ANY(input.device_ids))
ORDER BY cd.device_id
LIMIT :limit::int
