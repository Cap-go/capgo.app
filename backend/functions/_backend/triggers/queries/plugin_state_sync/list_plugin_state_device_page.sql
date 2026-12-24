WITH input AS (
  SELECT :after::nullable(text) AS after_cursor
)
SELECT cd.device_id, cd.channel_id
FROM input
CROSS JOIN public.channel_devices cd
WHERE cd.app_id = :appId AND (input.after_cursor IS NULL OR cd.device_id > input.after_cursor)
ORDER BY cd.device_id
LIMIT :limit
