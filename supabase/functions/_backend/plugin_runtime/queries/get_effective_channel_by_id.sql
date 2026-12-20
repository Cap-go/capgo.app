SELECT c.id::float8 AS id, c.name
FROM public.channels c
WHERE c.app_id = :appId
  AND c.id = :channelId
  AND CASE :platform::text
    WHEN 'android' THEN c.android
    WHEN 'electron' THEN c.electron
    ELSE c.ios
  END
  AND (c.public OR c.allow_device_self_set)
LIMIT 1
