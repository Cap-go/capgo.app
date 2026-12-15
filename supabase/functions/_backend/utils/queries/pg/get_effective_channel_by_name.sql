SELECT c.id::float8 AS id, c.name
FROM public.channels c
WHERE c.app_id = :appId
  AND c.name = :channelName
  AND (c.public OR c.allow_device_self_set)
  AND CASE :platform::text
    WHEN 'android' THEN c.android
    WHEN 'electron' THEN c.electron
    ELSE c.ios
  END
ORDER BY c.name, c.id
LIMIT 1
